use laravel::mail::{self, Message};
use laravel::prelude::*;
use laravel::queue::Queueable;
use laravel::workflow::{self, Run, workflow};
use laravel::{cache, sms};
use serde::{Deserialize, Serialize};

use crate::models::{Post, User};

/// The cache key that takes the fake payment gateway down.
pub const GATEWAY_DOWN: &str = "demo:gateway-down";

// ---- users.onboard: steps, a sleep, and a branch ----

#[derive(Queueable)]
pub struct OnboardUser {
    pub user_id: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Onboarded {
    pub posts: u64,
    pub tips_sent: bool,
}

#[workflow(name = "users.onboard")]
impl OnboardUser {
    async fn handle(self, run: &Run) -> laravel::Result<Onboarded> {
        run.step("send welcome email", self.send_welcome_email()).await?;
        run.set_attribute("phase", "settling in");

        run.sleep(20.seconds()).named("let them settle in").await?;

        let posts = run.step("count posts", self.count_posts()).await?;
        if posts == 0 {
            run.step("send tips", self.send_tips()).await?;
        }
        run.set_attribute("phase", "onboarded");

        Ok(Onboarded {
            posts,
            tips_sent: posts == 0,
        })
    }
}

impl OnboardUser {
    async fn send_welcome_email(&self) -> laravel::Result<()> {
        let user = User::find_or_fail(self.user_id).await?;
        let verify_url = laravel::url::to(&format!("/verify-email/{}?signature=demo-{}", user.id, user.id * 7919));
        let code = 100_000 + (user.id * 7919) % 900_000;

        mail::to(user.email.as_str())
            .send(
                Message::new()
                    .subject(format!("Welcome aboard, {}!", user.name))
                    .html(format!(
                        "<h1>Welcome, {name}!</h1>\
                         <p>Confirm your email address to finish setting up your account.</p>\
                         <p><a href=\"{verify_url}\" style=\"background:#7c3aed;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none\">Verify email</a></p>\
                         <p>Or enter this verification code: <strong>{code}</strong></p>",
                        name = user.name,
                    ))
                    .text(format!(
                        "Welcome, {}!\n\nVerify your email: {verify_url}\n\nYour verification code: {code}\n",
                        user.name
                    )),
            )
            .await?;

        Ok(())
    }

    async fn count_posts(&self) -> laravel::Result<u64> {
        Post::query().filter(Post::user_id.eq(self.user_id)).count().await
    }

    async fn send_tips(&self) -> laravel::Result<()> {
        let user = User::find_or_fail(self.user_id).await?;

        mail::to(user.email.as_str())
            .send(
                Message::new()
                    .subject("3 tips for your first post")
                    .text("1. Pick a topic.\n2. Write a draft.\n3. Publish it: http://127.0.0.1:8000/posts\n"),
            )
            .await?;

        Ok(())
    }
}

// ---- expenses.approve: waits for a human decision through a signed resume URL ----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum Decision {
    Approved,
    Rejected { reason: String },
}

#[derive(Queueable)]
pub struct ApproveExpense {
    pub expense_id: i64,
    pub amount_cents: i64,
    pub manager_email: String,
}

#[workflow(name = "expenses.approve")]
impl ApproveExpense {
    async fn handle(self, run: &Run) -> laravel::Result<String> {
        let token = decision_token(self.expense_id);

        run.step("email the manager", self.email_manager(&token)).await?;
        run.set_attribute("phase", "awaiting approval");

        let decision = run.wait_for::<Decision>(&token).timeout(1.hours()).await?;

        let outcome = match decision {
            Some(Decision::Approved) => {
                run.step("pay out", self.pay_out()).await?;
                "paid out"
            }
            Some(Decision::Rejected { reason }) => {
                run.step("notify the employee", self.notify_rejection(reason)).await?;
                "rejected"
            }
            None => "expired",
        };
        run.set_attribute("phase", outcome);

        Ok(outcome.to_owned())
    }
}

pub fn decision_token(expense_id: i64) -> String {
    format!("expenses.{expense_id}.decision")
}

impl ApproveExpense {
    async fn email_manager(&self, token: &str) -> laravel::Result<()> {
        let approve_url = workflow::resume_url(token, Decision::Approved)?
            .expires(1.hours())
            .to_string();
        let amount = format!("${}.{:02}", self.amount_cents / 100, self.amount_cents % 100);

        mail::to(self.manager_email.as_str())
            .send(
                Message::new()
                    .subject(format!("Expense #{} needs your approval ({amount})", self.expense_id))
                    .html(format!(
                        "<h1>Expense #{id}</h1><p>An expense of <strong>{amount}</strong> is waiting for you.</p>\
                         <p><a href=\"{approve_url}\">Approve expense</a></p>",
                        id = self.expense_id,
                    ))
                    .text(format!(
                        "Expense #{} for {amount} is waiting for your approval.\n\nApprove: {approve_url}\n",
                        self.expense_id
                    )),
            )
            .await?;

        Ok(())
    }

    async fn pay_out(&self) -> laravel::Result<String> {
        sms::to("+15555550123")
            .send(format!(
                "Expense #{} was approved. Your payout code is {}.",
                self.expense_id,
                4000 + self.expense_id
            ))
            .await?;

        Ok(format!("payout_{}", self.expense_id))
    }

    async fn notify_rejection(&self, reason: String) -> laravel::Result<()> {
        tracing::info!(expense.id = self.expense_id, %reason, "Expense rejected");

        Ok(())
    }
}

// ---- orders.charge: a step that fails for good while the gateway is down, to retry from Studio ----

#[derive(Debug, thiserror::Error)]
#[error("the payment gateway declined the charge: gateway offline")]
pub struct GatewayOffline;

#[derive(Queueable)]
pub struct ChargeOrder {
    pub order_id: i64,
}

#[workflow(name = "orders.charge")]
impl ChargeOrder {
    async fn handle(self, run: &Run) -> laravel::Result<String> {
        run.step("reserve inventory", self.reserve_inventory()).await?;

        let receipt = run
            .step("charge card", self.charge_card())
            .tries(2)
            .backoff([2.seconds()])
            .await?;

        run.step("send receipt", self.send_receipt(&receipt)).await?;

        Ok(receipt)
    }
}

impl ChargeOrder {
    async fn reserve_inventory(&self) -> laravel::Result<u64> {
        Post::query().count().await
    }

    async fn charge_card(&self) -> laravel::Result<String> {
        if cache::has(GATEWAY_DOWN).await? {
            return Err(laravel::Error::new(502, GatewayOffline));
        }

        Ok(format!("re_{:06}", self.order_id * 31))
    }

    async fn send_receipt(&self, receipt: &str) -> laravel::Result<()> {
        mail::to("customer@example.com")
            .send(
                Message::new()
                    .subject(format!("Receipt for order #{}", self.order_id))
                    .text(format!("Thanks! Your receipt number is {receipt}.\n")),
            )
            .await?;

        Ok(())
    }
}
