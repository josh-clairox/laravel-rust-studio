//! Queues: what's waiting, what failed, and running failed jobs again.

use laravel::testing::prelude::*;

use crate::app::{SendReport, configure, create, create_with_queue};

#[laravel::test(app = create_with_queue)]
async fn a_waiting_job_is_listed_with_its_name_and_data(app: Application) -> laravel::Result<()> {
    SendReport { report_id: 7 }.dispatch().await?;

    let queues = app.get("/studio/api/queues").await.assert_ok().json();
    assert_eq!(queues["default_connection"], "database");
    assert_eq!(queues["all_paused"], false);
    let queue = queues["queues"]
        .as_array()
        .and_then(|queues| queues.iter().find(|queue| queue["connection"] == "database"))
        .expect("the database connection's queue is listed");
    assert_eq!(queue["queue"], "default");
    assert_eq!(queue["pending"], 1);
    assert_eq!(queue["paused"], false);

    let job = &queues["pending_jobs"][0];
    assert_eq!(job["job_name"], "reports.send");
    assert_eq!(job["state"], "pending");
    assert_eq!(job["attempts"], 0);
    assert_eq!(job["data"], json!({ "report_id": 7 }));

    Ok(())
}

#[laravel::test(app = create_with_queue)]
async fn only_the_queues_in_use_are_listed(app: Application) -> laravel::Result<()> {
    // The `redis` and `sqs` connections every application is configured with aren't asked for
    // their depths, which would connect to them...
    app.get("/studio/api/queues")
        .await
        .assert_ok()
        .assert_json_count_at("queues", 1)
        .assert_json_path("queues.0.connection", "database")
        .assert_json_path("queues.0.queue", "default");

    // A queue shows up once a job is on it...
    SendReport { report_id: 7 }.dispatch().on_queue("reports").await?;
    app.get("/studio/api/queues")
        .await
        .assert_json_count_at("queues", 2)
        .assert_json_path("queues.0.queue", "default")
        .assert_json_path("queues.0.pending", 0)
        .assert_json_path("queues.1.queue", "reports")
        .assert_json_path("queues.1.pending", 1);

    Ok(())
}

#[laravel::test(app = create_with_queue)]
async fn a_batch_shows_its_progress_and_is_cancelled(app: Application) -> laravel::Result<()> {
    let batch = laravel::queue::batch([SendReport { report_id: 1 }, SendReport { report_id: 2 }])
        .name("Monthly reports")
        .await?;

    let queues = app.get("/studio/api/queues").await.assert_ok().json();
    let listed = &queues["batches"][0];
    assert_eq!(listed["id"], batch.to_string());
    assert_eq!(listed["name"], "Monthly reports");
    assert_eq!(listed["total_jobs"], 2);
    assert_eq!(listed["pending_jobs"], 2);
    assert_eq!(listed["processed_jobs"], 0);
    assert_eq!(listed["status"], "running");
    // A waiting job names the batch it's part of...
    assert_eq!(queues["pending_jobs"][0]["batch_id"], batch.to_string());

    app.post(format!("/studio/api/queues/batches/{batch}/cancel"))
        .await
        .assert_ok()
        .assert_json_path("ok", true);
    app.get("/studio/api/queues")
        .await
        .assert_json_path("batches.0.status", "cancelled");

    app.post("/studio/api/queues/batches/not-a-batch/cancel")
        .await
        .assert_status(400);

    Ok(())
}

#[laravel::test]
async fn a_queue_that_cant_be_read_says_why() {
    // The tests build Laravel without its `redis` feature, so the connection can't be opened...
    let app = configure().with_env("QUEUE_CONNECTION", "redis").create();

    app.get("/studio/api/queues")
        .await
        .assert_ok()
        .assert_json_count_at("queues", 1)
        .assert_json_path("queues.0.connection", "redis")
        .assert_json_path("queues.0.pending", 0)
        .assert_json_path_where("queues.0.error", |error: String| !error.is_empty());
    app.get("/studio/api/agent/diagnose")
        .await
        .assert_json_path("issues.0.category", "queue_unreachable")
        .assert_json_path("issues.0.title", "Queue `redis:default` can't be read")
        // It holds now, whenever it began...
        .assert_json_missing_path("issues.0.last_seen_ms");
}

#[laravel::test(app = create_with_queue)]
async fn a_failed_job_is_listed_retried_and_deleted(app: Application) -> laravel::Result<()> {
    SendReport { report_id: 7 }.dispatch().await?;
    app.command("queue:work --stop-when-empty").await;

    let failed = app.get("/studio/api/queues/failed").await.assert_ok().json();
    let job = &failed["failed_jobs"][0];
    assert_eq!(job["job_name"], "reports.send");
    assert_eq!(job["connection"], "database");
    assert_eq!(job["queue"], "default");
    assert_eq!(job["error"], "the mail server refused the connection");
    assert_eq!(job["data"], json!({ "report_id": 7 }));
    let id = job["id"].as_i64().expect("the failed job has a number");

    // The failed job and the error it reported are one problem, at the line that raised the error...
    app.get("/studio/api/agent/diagnose")
        .await
        .assert_json_path("issue_count", 1)
        .assert_json_path("issues.0.category", "job_failed")
        .assert_json_path("issues.0.detail", "the mail server refused the connection")
        .assert_json_path_where("issues.0.location", |location: String| {
            location.starts_with("tests/studio/app.rs:")
        })
        // It says when the job failed...
        .assert_json_path_where("issues.0.last_seen_ms", |failed: i64| failed > 0);
    app.get("/studio/api/queues/failed?search=mail+server")
        .await
        .assert_json_count_at("failed_jobs", 1);
    app.get("/studio/api/queues/failed?search=nothing-like-it")
        .await
        .assert_json_count_at("failed_jobs", 0);

    // A retry puts the job back on its queue and takes it off the failed list...
    app.post(format!("/studio/api/queues/failed/{id}/retry"))
        .await
        .assert_ok()
        .assert_json_path("ok", true);
    app.get("/studio/api/queues")
        .await
        .assert_json_count_at("failed_jobs", 0)
        .assert_json_path("pending_jobs.0.job_name", "reports.send")
        .assert_json_path("pending_jobs.0.data.report_id", 7);

    // It fails again, and this time it's deleted, by its job ID...
    app.command("queue:work --stop-when-empty").await;
    let failed = app.get("/studio/api/queues/failed").await.assert_ok().json();
    let job_id = failed["failed_jobs"][0]["job_id"]
        .as_str()
        .expect("the failed job has an ID")
        .to_owned();
    app.delete(format!("/studio/api/queues/failed/{job_id}"))
        .await
        .assert_ok()
        .assert_json_path("ok", true);
    app.get("/studio/api/queues/failed")
        .await
        .assert_json_count_at("failed_jobs", 0);

    app.post("/studio/api/queues/failed/999/retry")
        .await
        .assert_ok()
        .assert_json_path("ok", false);
    app.delete("/studio/api/queues/failed/999")
        .await
        .assert_ok()
        .assert_json_path("ok", false);

    Ok(())
}

#[laravel::test(app = create_with_queue)]
async fn every_failed_job_is_retried_or_flushed_at_once(app: Application) -> laravel::Result<()> {
    for report_id in 1..=3 {
        SendReport { report_id }.dispatch().await?;
    }
    app.command("queue:work --stop-when-empty").await;
    app.get("/studio/api/queues/failed")
        .await
        .assert_json_count_at("failed_jobs", 3);

    app.post("/studio/api/queues/failed/retry-all")
        .await
        .assert_ok()
        .assert_json_path("detail.retried", 3);
    app.get("/studio/api/queues")
        .await
        .assert_json_count_at("failed_jobs", 0)
        .assert_json_count_at("pending_jobs", 3);

    app.command("queue:work --stop-when-empty").await;
    app.post("/studio/api/queues/failed/flush")
        .await
        .assert_ok()
        .assert_json_path("detail.deleted", 3);
    app.get("/studio/api/queues/failed")
        .await
        .assert_json_count_at("failed_jobs", 0);

    Ok(())
}

#[laravel::test(app = create_with_queue)]
async fn a_paused_queue_is_shown_and_diagnosed(app: Application) -> laravel::Result<()> {
    SendReport { report_id: 7 }.dispatch().await?;

    app.post("/studio/api/queues/pause")
        .json(json!({ "connection": "database", "queue": "default" }))
        .await
        .assert_ok()
        .assert_json_path("ok", true);

    let queues = app.get("/studio/api/queues").await.assert_ok().json();
    let paused = queues["queues"].as_array().is_some_and(|queues| {
        queues
            .iter()
            .any(|queue| queue["connection"] == "database" && queue["paused"] == true)
    });
    assert!(paused, "{queues}");
    app.get("/studio/api/agent/diagnose")
        .await
        .assert_json_path("issues.0.category", "queue_paused");

    // A worker leaves a paused queue's jobs alone...
    app.command("queue:work --stop-when-empty").await;
    app.get("/studio/api/queues")
        .await
        .assert_json_count_at("pending_jobs", 1);

    app.post("/studio/api/queues/continue")
        .json(json!({ "connection": "database", "queue": "default" }))
        .await
        .assert_ok();
    app.post("/studio/api/queues/pause")
        .json(json!({ "all": true }))
        .await
        .assert_ok();
    app.get("/studio/api/queues").await.assert_json_path("all_paused", true);
    app.post("/studio/api/queues/continue")
        .json(json!({ "all": true }))
        .await
        .assert_ok();
    app.get("/studio/api/queues")
        .await
        .assert_json_path("all_paused", false);

    Ok(())
}

#[laravel::test(app = create)]
async fn a_queue_that_runs_jobs_at_once_keeps_nothing_to_show(app: Application) {
    app.get("/studio/api/queues")
        .await
        .assert_ok()
        .assert_json_path("default_connection", "sync")
        .assert_json_count_at("pending_jobs", 0)
        .assert_json_count_at("failed_jobs", 0);
}
