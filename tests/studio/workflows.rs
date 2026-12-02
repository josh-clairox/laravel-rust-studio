//! Durable workflow runs: listing them, reading one, and resuming, cancelling, and retrying them.

use laravel::cache;
use laravel::testing::prelude::*;

use crate::app::{ApproveExpense, ChargeOrder, GATEWAY_DOWN, configure, create, create_with_queue};

#[laravel::test(app = create)]
async fn a_waiting_run_is_listed_with_the_token_it_waits_for(app: Application) -> laravel::Result<()> {
    let run_id = ApproveExpense { expense_id: 42 }
        .start()
        .attribute("tenant", "acme")
        .await?
        .to_string();

    let list = app.get("/studio/api/workflows").await.assert_ok().json();
    assert_eq!(list["source"], "database");
    assert_eq!(list["counts"], json!({ "waiting": 1 }));
    let run = &list["runs"][0];
    assert_eq!(run["id"], run_id);
    assert_eq!(run["workflow"], "expenses.approve");
    assert_eq!(run["status"], "waiting");
    assert_eq!(run["waiting_tokens"], json!(["expenses.42.decision"]));
    assert_eq!(
        run["attributes"],
        json!({ "phase": "awaiting approval", "tenant": "acme" })
    );
    assert_eq!(run["step_count"], 2);

    for (filter, matches) in [
        ("status=waiting", 1),
        ("status=failed", 0),
        ("workflow=expenses.approve", 1),
        ("workflow=orders.charge", 0),
        ("attribute=tenant=acme", 1),
        ("attribute=tenant=other", 0),
        ("search=expenses", 1),
        ("search=nothing-like-it", 0),
    ] {
        app.get(format!("/studio/api/workflows?{filter}"))
            .await
            .assert_ok()
            .assert_json_count_at("runs", matches);
    }

    Ok(())
}

#[laravel::test(app = create)]
async fn a_run_shows_its_input_steps_outputs_and_waits(app: Application) -> laravel::Result<()> {
    let run_id = ApproveExpense { expense_id: 42 }.start().await?;

    let run = app
        .get(format!("/studio/api/workflows/{run_id}"))
        .await
        .assert_ok()
        .json();
    assert_eq!(run["status"], "waiting");
    assert_eq!(run["input"], json!({ "expense_id": 42 }));
    assert_eq!(run["can_cancel"], true);
    assert_eq!(run["can_retry"], false);
    assert_eq!(run["steps"][0]["kind"], "step");
    assert_eq!(run["steps"][0]["name"], "total the expense");
    assert_eq!(run["steps"][0]["status"], "completed");
    assert_eq!(run["steps"][0]["output"], 4200);
    assert_eq!(run["steps"][1]["kind"], "wait");
    assert_eq!(run["steps"][1]["name"], "expenses.42.decision");
    assert_eq!(run["steps"][1]["status"], "pending");
    assert_eq!(run["waits"][0]["token"], "expenses.42.decision");
    assert_eq!(run["waits"][0]["is_waiting"], true);

    let markdown = app
        .get(format!("/studio/api/workflows/{run_id}?format=markdown"))
        .await
        .assert_ok()
        .text();
    assert!(markdown.starts_with("# expenses.approve [waiting]"), "{markdown}");
    assert!(
        markdown.contains("- step `total the expense` [completed]"),
        "{markdown}"
    );
    assert!(
        markdown.contains("Waiting for a value on: `expenses.42.decision`."),
        "{markdown}"
    );

    app.get("/studio/api/workflows/01999999-0000-7000-8000-000000000000")
        .await
        .assert_status(404);
    app.get("/studio/api/workflows/not-a-run-id").await.assert_status(400);

    Ok(())
}

#[laravel::test(app = create)]
async fn resuming_gives_a_waiting_run_its_value(app: Application) -> laravel::Result<()> {
    let run_id = ApproveExpense { expense_id: 42 }.start().await?;

    app.post("/studio/api/workflows/resume")
        .json(json!({ "token": "expenses.42.decision", "value": "Approved" }))
        .await
        .assert_ok()
        .assert_json_path("ok", true)
        .assert_json_path("detail.outcome", "delivered");

    let run = app
        .get(format!("/studio/api/workflows/{run_id}"))
        .await
        .assert_ok()
        .json();
    assert_eq!(run["status"], "completed");
    assert_eq!(run["output"], "Approved 4200");
    assert_eq!(run["steps"][1]["output"], "Approved");
    assert_eq!(run["waits"], json!([]), "a finished run gives up its tokens");
    assert_eq!(run["can_cancel"], false);

    // The run finished and gave its token up, so a second click reaches no run...
    app.post("/studio/api/workflows/resume")
        .json(json!({ "token": "expenses.42.decision", "value": "Rejected" }))
        .await
        .assert_ok()
        .assert_json_path("ok", false)
        .assert_json_path("detail.outcome", "not_found");

    Ok(())
}

#[laravel::test(app = create)]
async fn cancelling_stops_a_run_and_keeps_the_reason(app: Application) -> laravel::Result<()> {
    let run_id = ApproveExpense { expense_id: 42 }.start().await?;

    app.post(format!("/studio/api/workflows/{run_id}/cancel"))
        .json(json!({ "reason": "the employee withdrew it" }))
        .await
        .assert_ok()
        .assert_json_path("ok", true);

    app.get(format!("/studio/api/workflows/{run_id}"))
        .await
        .assert_ok()
        .assert_json_path("status", "cancelled")
        .assert_json_path("error", "the employee withdrew it");

    // A run that ended can't be cancelled again, and a body is optional...
    app.post(format!("/studio/api/workflows/{run_id}/cancel"))
        .await
        .assert_ok()
        .assert_json_path("ok", false);

    Ok(())
}

#[laravel::test(app = create_with_queue)]
async fn a_failed_run_is_retried_from_the_step_that_failed(app: Application) -> laravel::Result<()> {
    cache::put(GATEWAY_DOWN, true, 60.seconds()).await?;
    let run_id = ChargeOrder { order_id: 7 }.start().await?;
    app.command("queue:work --stop-when-empty").await;

    let failed = app
        .get(format!("/studio/api/workflows/{run_id}"))
        .await
        .assert_ok()
        .json();
    assert_eq!(failed["status"], "failed");
    assert_eq!(failed["can_retry"], true);
    assert_eq!(failed["steps"][0]["status"], "completed");
    assert_eq!(failed["steps"][1]["name"], "charge the card");
    assert_eq!(failed["steps"][1]["status"], "failed");
    assert_eq!(failed["steps"][1]["error"], "the gateway is down");

    // The run's failure and the error it reported are one problem...
    app.get("/studio/api/agent/diagnose")
        .await
        .assert_ok()
        .assert_json_path("status", "critical")
        .assert_json_path("issue_count", 1)
        .assert_json_path("issues.0.category", "workflow_failed")
        .assert_json_path("issues.0.resource_id", run_id.to_string())
        // It says when the run failed...
        .assert_json_path_where("issues.0.last_seen_ms", |failed: i64| failed > 0);

    cache::forget(GATEWAY_DOWN).await?;
    app.post(format!("/studio/api/workflows/{run_id}/retry"))
        .await
        .assert_ok()
        .assert_json_path("ok", true)
        .assert_json_path("detail.queued", true);

    // The retry queued the run's next advance, as `workflow:retry` does, for a worker to take...
    app.get(format!("/studio/api/workflows/{run_id}"))
        .await
        .assert_json_path("status", "pending")
        .assert_json_count_at("steps", 1);
    app.get("/studio/api/queues")
        .await
        .assert_json_path("pending_jobs.0.job_name", "laravel.workflow.advance.v1")
        .assert_json_path("pending_jobs.0.display_name", "workflow orders.charge")
        .assert_json_path("pending_jobs.0.data.run_id", run_id.to_string());

    app.command("queue:work --stop-when-empty").await;

    app.get(format!("/studio/api/workflows/{run_id}"))
        .await
        .assert_json_path("status", "completed")
        .assert_json_path("output", "receipt-7")
        .assert_json_path("steps.0.tries", 1);

    // Only a failed run can be retried...
    app.post(format!("/studio/api/workflows/{run_id}/retry"))
        .await
        .assert_ok()
        .assert_json_path("ok", false);

    Ok(())
}

#[laravel::test(app = create_with_queue)]
async fn recovering_queues_the_runs_whose_wake_up_was_lost(app: Application) -> laravel::Result<()> {
    let run_id = ApproveExpense { expense_id: 42 }.start().await?;
    // The queue is cleared, as a `queue:clear` or a lost Redis would, before a worker ran the run...
    app.command("queue:clear").await.assert_successful();
    app.get("/studio/api/queues")
        .await
        .assert_json_count_at("pending_jobs", 0);

    app.post("/studio/api/workflows/recover")
        .await
        .assert_ok()
        .assert_json_path("ok", true)
        .assert_json_path("detail.enqueued", 1);

    app.command("queue:work --stop-when-empty").await;
    app.get(format!("/studio/api/workflows/{run_id}"))
        .await
        .assert_json_path("status", "waiting");

    Ok(())
}

#[laravel::test(app = create)]
async fn pruning_deletes_runs_that_finished_long_ago(app: Application) -> laravel::Result<()> {
    let finished = ApproveExpense { expense_id: 1 }.start().await?;
    laravel::workflow::cancel(finished).await?;
    let waiting = ApproveExpense { expense_id: 2 }.start().await?;

    app.post("/studio/api/workflows/prune")
        .json(json!({ "hours": 24 }))
        .await
        .assert_ok()
        .assert_json_path("detail.deleted", 0);

    app.travel(25.hours());
    app.post("/studio/api/workflows/prune")
        .json(json!({ "hours": 24 }))
        .await
        .assert_ok()
        .assert_json_path("detail.deleted", 1);

    app.get(format!("/studio/api/workflows/{finished}"))
        .await
        .assert_status(404);
    app.get(format!("/studio/api/workflows/{waiting}")).await.assert_ok();

    Ok(())
}

#[laravel::test]
async fn a_store_other_than_the_database_shows_the_runs_studio_saw() -> laravel::Result<()> {
    let app = configure().with_env("WORKFLOW_STORE", "memory").create();
    let (_store, _capturing) = crate::app::capture(&app).await;

    app.scope(async || {
        let run_id = ApproveExpense { expense_id: 42 }.start().await?;

        let list = app.get("/studio/api/workflows").await.assert_ok().json();
        assert_eq!(list["source"], "live");
        assert_eq!(list["store_driver"], "memory");
        assert_eq!(list["runs"][0]["id"], run_id.to_string());
        assert_eq!(list["runs"][0]["status"], "waiting");
        assert_eq!(list["runs"][0]["waiting_tokens"], json!(["expenses.42.decision"]));

        app.get(format!("/studio/api/workflows/{run_id}"))
            .await
            .assert_ok()
            .assert_json_path("source", "live")
            .assert_json_path("steps.0.name", "total the expense");

        Ok(())
    })
    .await
}
