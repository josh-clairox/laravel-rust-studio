//! What Studio offers a coding agent: its documents, its reports, its wait, and its MCP server.

use laravel::testing::prelude::*;

use crate::app::{capture, create};

#[laravel::test(app = create)]
async fn the_documents_name_the_studio_they_were_served_from(app: Application) {
    app.get("/studio/llms.txt")
        .await
        .assert_ok()
        .assert_header("content-type", "text/plain; charset=utf-8")
        .assert_see("# Laravel Rust Studio — Bookings")
        .assert_see("GET http://localhost/studio/api/agent/diagnose")
        .assert_see("POST http://localhost/studio/api/workflows/resume")
        .assert_see("POST http://localhost/studio/mcp");

    app.get("/studio/skill.md")
        .await
        .assert_ok()
        .assert_header("content-type", "text/markdown; charset=utf-8")
        .assert_see("name: laravel-rust-studio")
        .assert_see("http://localhost/studio/api/agent/last-request?format=markdown")
        .assert_dont_see("{{studio}}");
}

#[laravel::test(app = create)]
async fn the_skill_command_prints_the_skill_for_the_applications_url(app: Application) {
    app.command("studio:skill --print")
        .await
        .assert_successful()
        .assert_output_contains("name: laravel-rust-studio")
        .assert_output_contains("http://localhost/studio/api/agent/diagnose");
}

#[laravel::test(app = create)]
async fn a_quiet_application_is_healthy(app: Application) {
    app.get("/studio/api/agent/diagnose")
        .await
        .assert_ok()
        .assert_json_path("status", "healthy")
        .assert_json_path("issue_count", 0)
        .assert_json_count_at("before_restart", 0);

    app.get("/studio/api/agent/diagnose?format=markdown")
        .await
        .assert_ok()
        .assert_header("content-type", "text/markdown; charset=utf-8")
        .assert_see("# Diagnostics — HEALTHY")
        .assert_see("None found.");

    app.get("/studio/api/agent/last-request").await.assert_status(404);
    app.get("/studio/api/agent/last-error").await.assert_status(404);
    app.get("/studio/api/agent/last-mail").await.assert_status(404);
}

#[laravel::test(app = create)]
async fn the_reports_say_what_went_wrong_and_where(app: Application) {
    let (_store, _capturing) = capture(&app).await;
    app.get("/posts").await.assert_ok();
    app.get("/boom").await.assert_status(500);

    let diagnosis = app
        .get("/studio/api/agent/diagnose?format=markdown")
        .await
        .assert_ok()
        .text();
    assert!(
        diagnosis.starts_with("# Diagnostics — CRITICAL (1 critical, 1 warning)"),
        "{diagnosis}"
    );
    assert!(
        diagnosis.contains("**CRITICAL** [exception] at `tests/studio/app.rs:"),
        "{diagnosis}"
    );
    // Each problem says when it was last seen...
    assert!(
        diagnosis.contains("ReportFailed: the report couldn't be built — "),
        "{diagnosis}"
    );
    assert!(diagnosis.contains("Raised during GET /boom."), "{diagnosis}");
    assert!(
        diagnosis.contains("**WARNING** [n_plus_one] at `tests/studio/app.rs:"),
        "{diagnosis}"
    );
    // Nothing of an earlier run is in it, so nothing is set apart...
    assert!(!diagnosis.contains("restarted"), "{diagnosis}");

    let summary = app
        .get("/studio/api/agent/summary?format=markdown")
        .await
        .assert_ok()
        .text();
    assert!(summary.starts_with("# Bookings (testing) — CRITICAL"), "{summary}");
    assert!(summary.contains("2 requests captured (1 failed"), "{summary}");
    assert!(summary.contains("- GET /boom → 500"), "{summary}");
    assert!(summary.contains("- GET /posts → 200"), "{summary}");

    app.get("/studio/api/agent/summary")
        .await
        .assert_ok()
        .assert_json_path("health", "critical")
        .assert_json_path("metrics.total_requests", 2)
        .assert_json_path("latest_requests.0.name", "GET /boom");

    let error = app
        .get("/studio/api/agent/last-error?format=markdown")
        .await
        .assert_ok()
        .text();
    assert!(
        error.starts_with("# ReportFailed\n\nthe report couldn't be built"),
        "{error}"
    );
    assert!(error.contains("- Raised at: `tests/studio/app.rs:"), "{error}");
    assert!(error.contains("## Caused by"), "{error}");
}

#[laravel::test(app = create)]
async fn the_last_request_is_a_tree_of_its_spans(app: Application) {
    let (_store, _capturing) = capture(&app).await;
    app.get("/posts").await.assert_ok();
    app.get("/hello/taylor").await.assert_ok();

    let latest = app
        .get("/studio/api/agent/last-request?format=markdown")
        .await
        .assert_ok()
        .text();
    assert!(latest.starts_with("# GET /hello/taylor → 200"), "{latest}");
    assert!(latest.contains("Route: `/hello/{name}`"), "{latest}");

    let posts = app
        .get("/studio/api/agent/last-request?format=markdown&path=/posts")
        .await
        .assert_ok()
        .text();
    assert!(posts.starts_with("# GET /posts → 200"), "{posts}");
    assert!(posts.contains("11 queries in"), "{posts}");
    assert!(posts.contains("3 of them repeats (N+1)"), "{posts}");
    // The four lookups show as one line...
    assert!(posts.contains("SELECT authors ×4"), "{posts}");
    assert!(posts.contains("← N+1"), "{posts}");
    assert_eq!(
        posts.matches("from \"authors\"").count() + posts.matches("from `authors`").count(),
        1,
        "{posts}"
    );

    app.get("/studio/api/agent/last-request?path=/posts")
        .await
        .assert_ok()
        .assert_json_path("trace.name", "GET /posts")
        .assert_json_count_at("queries", 11);
    app.get("/studio/api/agent/last-request?path=/nope")
        .await
        .assert_status(404);
}

#[laravel::test(app = create)]
async fn the_last_mail_gives_its_links_and_codes(app: Application) {
    let (_store, _capturing) = capture(&app).await;
    app.get("/welcome").await.assert_ok();

    app.get("/studio/api/agent/last-mail?to=taylor@example.com")
        .await
        .assert_ok()
        .assert_json_path("subject", "Welcome aboard")
        .assert_json_path("extracted_codes.0", "482913")
        .assert_json_path("extracted_urls.0", "http://localhost/verify/7?signature=abc&expires=9");

    let mail = app
        .get("/studio/api/agent/last-mail?format=markdown")
        .await
        .assert_ok()
        .text();
    assert!(mail.starts_with("# Welcome aboard"), "{mail}");
    assert!(mail.contains("## Codes\n\n- `482913`"), "{mail}");
    assert!(
        mail.contains("## Links\n\n- http://localhost/verify/7?signature=abc&expires=9"),
        "{mail}"
    );

    app.get("/studio/api/agent/last-mail?to=someone-else")
        .await
        .assert_status(404);
}

#[laravel::test(app = create)]
async fn waiting_returns_what_already_happened_or_gives_up(app: Application) {
    let (_store, _capturing) = capture(&app).await;

    app.get("/studio/api/agent/wait?for=mail&timeout=0")
        .await
        .assert_ok()
        .assert_json_path("matched", false);

    app.get("/welcome").await.assert_ok();

    app.get("/studio/api/agent/wait?for=mail&contains=taylor@example.com&timeout=0")
        .await
        .assert_ok()
        .assert_json_path("matched", true)
        .assert_json_path("event.type", "mail")
        .assert_json_path("event.data.extracted_codes.0", "482913");
    app.get("/studio/api/agent/wait?for=request&contains=/welcome&timeout=0")
        .await
        .assert_ok()
        .assert_json_path("event.data.name", "GET /welcome");
    app.get("/studio/api/agent/wait?for=mail&contains=abigail@example.com&timeout=0")
        .await
        .assert_ok()
        .assert_json_path("matched", false);

    // Every word must be in the record...
    app.get("/studio/api/agent/wait?for=mail&contains=taylor@example.com+welcome&timeout=0")
        .await
        .assert_json_path("matched", true);
    app.get("/studio/api/agent/wait?for=mail&contains=taylor@example.com+goodbye&timeout=0")
        .await
        .assert_json_path("matched", false);
    app.get("/studio/api/agent/wait?for=exception&timeout=0")
        .await
        .assert_ok()
        .assert_json_path("matched", false);

    // `NaN` parses as a number of seconds, and counts as none given...
    app.get("/studio/api/agent/wait?for=mail&contains=taylor@example.com&timeout=nan&lookback=nan")
        .await
        .assert_ok()
        .assert_json_path("matched", true);
}

#[laravel::test(app = create)]
async fn the_mcp_server_lists_and_calls_its_tools(app: Application) {
    let (_store, _capturing) = capture(&app).await;
    app.get("/posts").await.assert_ok();
    let call = |id: u32, method: &str, params: serde_json::Value| {
        app.post("/studio/mcp")
            .json(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
    };

    call(
        1,
        "initialize",
        json!({ "protocolVersion": "2025-03-26", "capabilities": {} }),
    )
    .await
    .assert_ok()
    .assert_json_path("id", 1)
    .assert_json_path("result.protocolVersion", "2025-03-26")
    .assert_json_path("result.serverInfo.name", "laravel-rust-studio");
    call(2, "initialize", json!({ "protocolVersion": "1999-01-01" }))
        .await
        .assert_json_path("result.protocolVersion", "2025-06-18");

    // A notification gets no answer...
    app.post("/studio/mcp")
        .json(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
        .await
        .assert_status(202);

    let tools = call(3, "tools/list", json!({})).await.assert_ok().json();
    let names: Vec<&str> = tools["result"]["tools"]
        .as_array()
        .expect("the tools are listed")
        .iter()
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    for tool in [
        "studio_diagnose",
        "studio_trace",
        "studio_wait",
        "studio_mail",
        "studio_resume_workflow",
    ] {
        assert!(names.contains(&tool), "{tool} is missing from {names:?}");
    }
    assert!(tools["result"]["tools"].as_array().is_some_and(|tools| {
        tools.iter().all(|tool| {
            tool["inputSchema"]["type"] == "object" && tool["description"].as_str().is_some_and(|text| text.len() > 40)
        })
    }));

    let trace = call(
        4,
        "tools/call",
        json!({ "name": "studio_trace", "arguments": { "path": "/posts" } }),
    )
    .await
    .assert_ok()
    .assert_json_path("result.isError", false)
    .json();
    let text = trace["result"]["content"][0]["text"]
        .as_str()
        .expect("the tool answers with text");
    assert!(text.starts_with("# GET /posts → 200"), "{text}");
    assert!(text.contains("SELECT authors ×4"), "{text}");

    call(5, "tools/call", json!({ "name": "studio_diagnose", "arguments": {} }))
        .await
        .assert_json_path("result.isError", false)
        .assert_json_path_where("result.content.0.text", |text: String| text.contains("[n_plus_one]"));

    call(6, "tools/call", json!({ "name": "studio_workflow", "arguments": {} }))
        .await
        .assert_json_path("result.isError", true)
        .assert_json_path("result.content.0.text", "the `id` argument is required");
    call(7, "tools/call", json!({ "name": "studio_nope", "arguments": {} }))
        .await
        .assert_json_path("result.isError", true);
    call(8, "resources/list", json!({}))
        .await
        .assert_ok()
        .assert_json_path("error.code", -32601);

    // A batch is answered as a batch, without its notifications...
    app.post("/studio/mcp")
        .json(json!([
            { "jsonrpc": "2.0", "id": 9, "method": "ping" },
            { "jsonrpc": "2.0", "method": "notifications/initialized" },
        ]))
        .await
        .assert_ok()
        .assert_json_count(1)
        .assert_json_path("0.id", 9);
}
