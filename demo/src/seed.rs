use laravel::db::seeder;
use laravel::model::create;

use crate::models::{Comment, Post, User};

const AUTHORS: [(&str, &str); 4] = [
    ("Taylor Otwell", "taylor@example.com"),
    ("Abigail Otwell", "abigail@example.com"),
    ("Mohamed Said", "mohamed@example.com"),
    ("Jess Archer", "jess@example.com"),
];

const TITLES: [&str; 6] = [
    "Durable workflows in production",
    "Why compile-time routes matter",
    "Eager loading without the footguns",
    "Queues that survive deploys",
    "Typed validation, end to end",
    "Shipping a framework with agents",
];

/// Fill the blog with a few authors, posts, and comments. Does nothing once users exist.
pub async fn demo_data() -> laravel::Result<bool> {
    if User::query().count().await? > 0 {
        return Ok(false);
    }

    for (index, (name, email)) in AUTHORS.into_iter().enumerate() {
        let user = create!(User { name, email }).await?;

        for (offset, title) in TITLES.into_iter().enumerate().skip(index).step_by(2) {
            let post = create!(Post {
                user: &user,
                title,
                body: format!("{title} — a longer write-up by {name}."),
                votes: (offset as i64 + 1) * 17,
            })
            .await?;

            for (author, _) in AUTHORS.into_iter().filter(|(other, _)| *other != name).take(2) {
                create!(Comment {
                    post: &post,
                    author,
                    body: "Great write-up!",
                })
                .await?;
            }
        }
    }

    Ok(true)
}

#[seeder(default)]
pub async fn database() -> laravel::Result<()> {
    demo_data().await.map(drop)
}
