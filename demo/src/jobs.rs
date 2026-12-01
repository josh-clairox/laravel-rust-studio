use std::time::Duration;

use laravel::queue::{Attempt, Queueable, job};

use crate::models::Post;

/// A well-behaved job: reads a post and takes a moment to "process" it.
#[derive(Queueable)]
pub struct RecountVotes {
    pub post_id: i64,
}

#[job(name = "posts.recount-votes", tries = 3)]
impl RecountVotes {
    async fn handle(self) -> laravel::Result<()> {
        let post = Post::find_or_fail(self.post_id).await?;
        tokio::time::sleep(Duration::from_millis(120)).await;
        tracing::info!(post.id = post.id, votes = post.votes, "Votes recounted");

        Ok(())
    }
}

#[derive(Debug, thiserror::Error)]
#[error("the webhook endpoint answered 503 Service Unavailable")]
pub struct WebhookUnavailable;

/// A job that always fails, so it ends up in `failed_jobs`.
#[derive(Queueable)]
pub struct DeliverWebhook {
    pub url: String,
    pub event: String,
}

#[job(name = "webhooks.deliver", tries = 2, backoff = 1.seconds())]
impl DeliverWebhook {
    async fn handle(self, attempt: &Attempt) -> laravel::Result<()> {
        tracing::warn!(url = %self.url, event = %self.event, attempt = attempt.number(), "Delivering webhook");

        Err(laravel::Error::new(500, WebhookUnavailable))
    }
}
