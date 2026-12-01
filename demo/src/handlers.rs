use std::time::Duration;

use laravel::http::{Streamed, client};
use laravel::model::create;
use laravel::prelude::*;
use laravel::view::Html;
use laravel::{cache, db, queue, workflow};
use serde_json::{Value, json};

use crate::jobs::{DeliverWebhook, RecountVotes};
use crate::models::{Comment, Post, User};
use crate::seed;
use crate::workflows::{ApproveExpense, ChargeOrder, Decision, GATEWAY_DOWN, OnboardUser, decision_token};

/// `GET /`: a menu of things to click, each of which gives Studio something to show.
pub async fn index() -> laravel::Result<Html> {
    seed::demo_data().await?;

    let links = [
        ("/posts", "List posts — with an N+1 query problem"),
        ("/posts/eager", "List posts — eager loaded"),
        ("/reports/slow", "Run a slow SQL report"),
        ("/cache", "Read through the cache"),
        ("/external", "Call an external HTTP API"),
        ("/summary/stream", "Stream a response, word by word"),
        (
            "/signup",
            "Sign up a user — starts the users.onboard workflow and sends mail",
        ),
        ("/expenses/submit", "Submit an expense — workflow waits for approval"),
        (
            "/orders/charge",
            "Charge an order — workflow fails while the gateway is down",
        ),
        ("/gateway/down", "Take the payment gateway down"),
        ("/gateway/up", "Bring the payment gateway back"),
        (
            "/jobs/dispatch",
            "Dispatch a batch of jobs, and one job that fails for good",
        ),
        ("/boom", "Return a 500 error"),
        ("/panic", "Panic inside a handler"),
        ("/studio", "→ Open Laravel Rust Studio"),
    ];
    let items: String = links
        .iter()
        .map(|(href, label)| format!("<li><a href=\"{href}\">{label}</a> <code>{href}</code></li>"))
        .collect();

    Ok(Html::raw(format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>Studio Demo</title>\
         <style>body{{font:16px/1.6 system-ui;max-width:720px;margin:48px auto;padding:0 16px;color:#18181b}}\
         code{{color:#71717a;font-size:13px;margin-left:6px}}a{{color:#6d28d9}}li{{margin:6px 0}}</style></head>\
         <body><h1>Studio Demo</h1><p>Click around, then open <a href=\"/studio\">/studio</a>. \
         Run <code>cargo run -p studio-demo -- queue:work</code> in another terminal to advance workflows and jobs.</p>\
         <ul>{items}</ul></body></html>"
    )))
}

/// `GET /posts`: loads each post's author and comments one post at a time.
pub async fn posts() -> laravel::Result<Json<Value>> {
    let posts = Post::query().order_by(Post::votes.desc()).get().await?;

    let mut listed = Vec::with_capacity(posts.len());
    for post in posts {
        let author = User::find_or_fail(post.user_id).await?;
        let comments = Comment::query().filter(Comment::post_id.eq(post.id)).count().await?;

        listed.push(json!({
            "id": post.id,
            "title": post.title,
            "votes": post.votes,
            "author": author.name,
            "comments": comments,
        }));
    }

    Ok(Json(json!({ "posts": listed })))
}

/// `GET /posts/eager`: the same list in three queries.
pub async fn posts_eager() -> laravel::Result<Json<Value>> {
    let posts = Post::query()
        .with((Post::user, Post::comments))
        .order_by(Post::votes.desc())
        .get()
        .await?;

    let listed: Vec<Value> = posts
        .iter()
        .map(|post| {
            json!({
                "id": post.id,
                "title": post.title,
                "votes": post.votes,
                "author": post.user.name,
                "comments": post.comments.len(),
            })
        })
        .collect();

    Ok(Json(json!({ "posts": listed })))
}

/// `GET /reports/slow`: a deliberately expensive query.
pub async fn slow_report() -> laravel::Result<Json<Value>> {
    let limit = 2_500_000_i64;
    // MySQL stops a recursion after 1,000 rows unless a hint raises its limit. To PostgreSQL and
    // SQLite the hint is a comment...
    let total: i64 = db::query!(
        "WITH RECURSIVE counter(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counter WHERE n < {limit}) \
         SELECT /*+ SET_VAR(cte_max_recursion_depth = 2500000) */ COUNT(*) FROM counter"
    )
    .scalar()
    .await?
    .unwrap_or_default();

    Ok(Json(json!({ "rows_scanned": total })))
}

/// `GET /cache`: the first hit misses and queries, later hits come from the cache.
pub async fn cached() -> laravel::Result<Json<Value>> {
    let titles: Vec<String> = cache::remember("posts:titles", 30.seconds(), async || {
        Post::query().order_by(Post::title).pluck(Post::title).await
    })
    .await?;

    Ok(Json(json!({ "titles": titles })))
}

/// `GET /external`: one outgoing request that succeeds and one that fails.
pub async fn external(request: Request) -> laravel::Result<Json<Value>> {
    let origin = request.origin();
    let version: Value = client::get(format!("{origin}/api/version")).await?.json()?;
    let missing = client::get(format!("{origin}/api/missing")).await?;

    Ok(Json(
        json!({ "version": version, "missing_status": missing.status().as_u16() }),
    ))
}

/// `GET /summary/stream`: answers at once, then streams for a second and a half, as an AI
/// model's reply does. Studio doesn't mistake it for a slow request.
pub async fn stream_summary() -> laravel::Result<Streamed> {
    let titles: Vec<String> = Post::query().order_by(Post::votes.desc()).pluck(Post::title).await?;

    Ok(Streamed::channel(async move |sender| {
        for word in titles.join(". ").split(' ') {
            tokio::time::sleep(Duration::from_millis(30)).await;
            sender.send(format!("{word} ")).await?;
        }

        Ok(())
    }))
}

#[laravel::query]
pub struct Signup {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// `GET /signup`: creates a user and starts their onboarding workflow.
pub async fn signup(Query(signup): Query<Signup>) -> laravel::Result<Json<Value>> {
    let stamp = laravel::now().timestamp().as_millisecond();
    let name = signup.name.unwrap_or_else(|| "New User".to_owned());
    let email = signup.email.unwrap_or_else(|| format!("user{stamp}@example.com"));

    let user = create!(User { name, email }).await?;
    let run_id = OnboardUser { user_id: user.id }
        .start()
        .attribute("user", user.id.to_string())
        .await?;

    Ok(Json(json!({ "user": user, "workflow_run": run_id })))
}

#[laravel::query]
pub struct NewExpense {
    pub amount: Option<i64>,
}

/// `GET /expenses/submit`: starts an approval that waits for the manager's decision.
pub async fn submit_expense(Query(expense): Query<NewExpense>) -> laravel::Result<Json<Value>> {
    let expense_id = laravel::now().timestamp().as_millisecond() % 100_000;
    let amount_cents = expense.amount.unwrap_or(12_950);

    let run_id = ApproveExpense {
        expense_id,
        amount_cents,
        manager_email: "manager@example.com".to_owned(),
    }
    .start()
    .attribute("expense", expense_id.to_string())
    .await?;

    Ok(Json(json!({
        "expense_id": expense_id,
        "workflow_run": run_id,
        "token": decision_token(expense_id),
        "approve": format!("/expenses/{expense_id}/approve"),
        "reject": format!("/expenses/{expense_id}/reject"),
    })))
}

/// `GET /expenses/{expense}/approve`
pub async fn approve_expense(Params(expense_id): Params<i64>) -> laravel::Result<Json<Value>> {
    let resumed = workflow::resume(decision_token(expense_id), Decision::Approved).await?;

    Ok(Json(json!({ "resumed": format!("{resumed:?}") })))
}

/// `GET /expenses/{expense}/reject`
pub async fn reject_expense(Params(expense_id): Params<i64>) -> laravel::Result<Json<Value>> {
    let decision = Decision::Rejected {
        reason: "Missing receipt".to_owned(),
    };
    let resumed = workflow::resume(decision_token(expense_id), decision).await?;

    Ok(Json(json!({ "resumed": format!("{resumed:?}") })))
}

/// `GET /orders/charge`: starts a charge that fails while the gateway is down.
pub async fn charge_order() -> laravel::Result<Json<Value>> {
    let order_id = laravel::now().timestamp().as_millisecond() % 100_000;
    let run_id = ChargeOrder { order_id }
        .start()
        .attribute("order", order_id.to_string())
        .await?;

    Ok(Json(json!({
        "order_id": order_id,
        "workflow_run": run_id,
        "gateway_down": cache::has(GATEWAY_DOWN).await?,
    })))
}

/// `GET /gateway/down`
pub async fn gateway_down() -> laravel::Result<Json<Value>> {
    cache::put(GATEWAY_DOWN, true, 1.hours()).await?;

    Ok(Json(json!({ "gateway": "down" })))
}

/// `GET /gateway/up`
pub async fn gateway_up() -> laravel::Result<Json<Value>> {
    cache::forget(GATEWAY_DOWN).await?;

    Ok(Json(json!({ "gateway": "up" })))
}

/// `GET /jobs/dispatch`: queues a batch of good jobs and one job that fails for good.
pub async fn dispatch_jobs() -> laravel::Result<Json<Value>> {
    seed::demo_data().await?;

    let posts = Post::query().limit(3).get().await?;
    let batch = queue::batch(posts.iter().map(|post| RecountVotes { post_id: post.id }))
        .name("Recount votes")
        .await?;

    DeliverWebhook {
        url: "https://hooks.example.com/orders".to_owned(),
        event: "order.shipped".to_owned(),
    }
    .dispatch()
    .await?;

    Ok(Json(
        json!({ "dispatched": posts.len() + 1, "batch": batch.to_string() }),
    ))
}

#[derive(Debug, thiserror::Error)]
#[error("the invoice PDF couldn't be rendered")]
pub struct InvoiceRenderFailed(#[source] std::io::Error);

/// `GET /boom`: a server error with a cause.
pub async fn boom() -> laravel::Result<Json<Value>> {
    let template = std::fs::read_to_string("resources/invoices/missing-template.html").map_err(InvoiceRenderFailed)?;

    Ok(Json(json!({ "template": template })))
}

/// `GET /panic`
pub async fn panic() -> Json<Value> {
    let votes: Vec<i64> = Vec::new();

    Json(json!({ "first": votes[0] }))
}

/// `GET /verify-email/{user}`: where the welcome email's link leads.
pub async fn verify_email(Params(user_id): Params<i64>) -> laravel::Result<Json<Value>> {
    let user = User::find_or_fail(user_id).await?;

    Ok(Json(json!({ "verified": user.email })))
}
