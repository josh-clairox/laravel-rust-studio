//! What Studio captures from an application's requests.

use laravel::testing::prelude::*;
use laravel_rust_studio::{QueryFilter, TraceFilter};

use crate::app::{capture, configure, create};

#[laravel::test(app = create)]
async fn a_request_becomes_a_trace_with_its_queries(app: Application) {
    let (store, _capturing) = capture(&app).await;

    app.get("/posts").await.assert_ok();

    let trace = store.latest_request_trace().expect("the request was captured");
    assert_eq!(trace.name, "GET /posts");
    assert_eq!(
        (trace.method.as_deref(), trace.path.as_deref(), trace.route.as_deref()),
        (Some("GET"), Some("/posts"), Some("/posts"))
    );
    assert_eq!(trace.status_code, Some(200));
    assert!(!trace.is_error);
    // Six inserts, the list, and one author lookup for each of the four posts...
    assert_eq!(trace.query_count, 11);
    assert_eq!(
        trace.duplicate_query_count, 3,
        "three of the four author lookups repeat the first"
    );

    let root = &trace.spans[0];
    assert_eq!((root.id, root.parent_id), (1, None));
    assert!(trace.spans[1..].iter().all(|span| span.parent_id == Some(1)));

    let lookups: Vec<_> = store
        .list_queries(
            &QueryFilter {
                trace_id: Some(&trace.id),
                duplicates: true,
                ..QueryFilter::default()
            },
            100,
        )
        .into_iter()
        .collect();
    assert_eq!(lookups.len(), 4);
    let lookup = &lookups[0];
    assert_eq!(lookup.table.as_deref(), Some("authors"));
    assert_eq!(lookup.operation.as_deref(), Some("SELECT"));
    assert!(!lookup.is_write);
    assert_eq!(lookup.vendor, None);
    let location = lookup
        .location
        .as_deref()
        .expect("the query knows the line that built it");
    assert!(location.starts_with("tests/studio/app.rs:"), "{location}");
    assert_eq!(lookup.bindings.len(), 1);
    // The builder binds every value as an `Option`, and the type's module path is left out...
    assert_eq!(lookup.bindings[0].type_name, "Option<i64>");
    assert_eq!(
        lookup.bindings[0].value, None,
        "a bound value stays hidden unless the query shows it"
    );
}

#[laravel::test(app = create)]
async fn reading_back_a_row_just_written_isnt_an_n_plus_one_query(app: Application) {
    let (store, _capturing) = capture(&app).await;

    app.get("/authors/import").await.assert_ok().assert_json_count(4);

    let trace = store.latest_request_trace().expect("the request was captured");
    assert_eq!(trace.query_count, 8);
    assert_eq!(trace.duplicate_query_count, 0, "each read repeats with its write");
    let reads: Vec<_> = trace
        .spans
        .iter()
        .filter(|span| span.name.starts_with("SELECT"))
        .collect();
    assert_eq!(reads.len(), 4);
    assert!(reads.iter().all(|span| span.read_back));

    let queries = store.list_queries(
        &QueryFilter {
            trace_id: Some(&trace.id),
            ..QueryFilter::default()
        },
        100,
    );
    assert_eq!(queries.iter().filter(|query| query.read_back).count(), 4);
    assert!(queries.iter().all(|query| query.read_back != query.is_write));
    let repeated = store.list_queries(
        &QueryFilter {
            trace_id: Some(&trace.id),
            duplicates: true,
            ..QueryFilter::default()
        },
        100,
    );
    assert!(repeated.is_empty());

    app.get("/studio/api/agent/diagnose")
        .await
        .assert_ok()
        .assert_json_path("status", "healthy");
    let tree = app
        .get("/studio/api/agent/last-request?format=markdown")
        .await
        .assert_ok()
        .text();
    assert!(tree.contains("SELECT authors ×4"), "{tree}");
    assert!(!tree.contains("N+1"), "{tree}");
}

#[laravel::test]
async fn a_response_that_streams_isnt_a_slow_request() {
    // The stream lasts 300ms, which would make the request slow if that were the handler's time...
    let app = configure().with_env("STUDIO_SLOW_REQUEST_MS", "150").create();
    let (store, _capturing) = capture(&app).await;

    app.get("/deploy").await.assert_ok().assert_see("Done");

    let trace = store.latest_request_trace().expect("the request was captured");
    assert_eq!(trace.status_code, Some(200));
    assert!(trace.duration_ms >= 300.0, "{}", trace.duration_ms);
    let responded_ms = trace.responded_ms.expect("the response went on streaming");
    assert!(responded_ms < 150.0, "{responded_ms}");

    let slow = store.list_traces(
        &TraceFilter {
            slow: true,
            ..TraceFilter::default()
        },
        10,
    );
    assert!(slow.is_empty());
    assert!(store.compute_metrics().p95_request_ms < 150.0);
    app.get("/studio/api/agent/diagnose")
        .await
        .assert_ok()
        .assert_json_path("status", "healthy");
    let line = app
        .get("/studio/api/agent/last-request?format=markdown")
        .await
        .assert_ok()
        .text();
    assert!(line.contains("ms, then streamed for 0."), "{line}");
}

#[laravel::test(app = create)]
async fn a_route_parameter_shows_in_the_path_and_not_in_the_route(app: Application) {
    let (store, _capturing) = capture(&app).await;

    app.get("/hello/taylor").await.assert_ok();

    let trace = store.latest_request_trace().expect("the request was captured");
    assert_eq!(trace.name, "GET /hello/taylor");
    assert_eq!(trace.route.as_deref(), Some("/hello/{name}"));
}

#[laravel::test(app = create)]
async fn repeated_reads_are_diagnosed_as_an_n_plus_one_query(app: Application) {
    let (store, _capturing) = capture(&app).await;

    app.get("/posts").await.assert_ok();

    let issues = store.diagnose_telemetry();
    let issue = issues
        .iter()
        .find(|issue| issue.category == "n_plus_one")
        .expect("the repeated author lookup is reported");
    assert_eq!(issue.severity, "warning");
    assert!(issue.title.contains("4×"), "{}", issue.title);
    assert!(issue.detail.contains("authors"), "{}", issue.detail);
    assert!(
        issue
            .location
            .as_deref()
            .is_some_and(|location| location.starts_with("tests/studio/app.rs:"))
    );
    assert!(
        !issues
            .iter()
            .any(|issue| issue.detail.to_lowercase().starts_with("insert")),
        "a loop of inserts isn't an N+1 query"
    );
}

#[laravel::test(app = create)]
async fn an_error_is_captured_once_with_its_type_causes_and_source_line(app: Application) {
    let (store, _capturing) = capture(&app).await;

    app.get("/boom").await.assert_status(500);

    let exceptions = store.list_exceptions(None, 10);
    assert_eq!(
        exceptions.len(),
        1,
        "the reporter and the log line describe one failure"
    );
    let exception = &exceptions[0];
    assert!(
        exception.error_type.ends_with("ReportFailed"),
        "{}",
        exception.error_type
    );
    assert_eq!(exception.message, "the report couldn't be built");
    assert_eq!(exception.causes.len(), 1);
    assert!(
        exception
            .location
            .as_deref()
            .is_some_and(|location| location.starts_with("tests/studio/app.rs:"))
    );
    assert_eq!(
        (exception.method.as_deref(), exception.path.as_deref()),
        (Some("GET"), Some("/boom"))
    );

    let trace = store.latest_request_trace().expect("the request was captured");
    assert_eq!(exception.trace_id.as_deref(), Some(trace.id.as_str()));
    assert_eq!(trace.status_code, Some(500));
    assert!(trace.is_error);
    assert_eq!(trace.exception_count, 1);
    assert_eq!(trace.error.as_deref(), Some("the report couldn't be built"));
}

#[laravel::test(app = create)]
async fn mail_is_captured_with_its_body_links_and_codes(app: Application) {
    let (store, _capturing) = capture(&app).await;

    app.get("/welcome").await.assert_ok();

    let mails = store.list_mails(None, None, 10);
    assert_eq!(
        mails.len(),
        1,
        "the mailer's two log lines and its span describe one email"
    );
    let mail = &mails[0];
    assert_eq!(mail.kind, "mail");
    assert_eq!(mail.subject.as_deref(), Some("Welcome aboard"));
    assert_eq!(mail.to.as_deref(), Some("taylor@example.com"));
    assert!(mail.html.as_deref().is_some_and(|html| html.contains("<a href")));
    assert_eq!(
        mail.extracted_urls,
        ["http://localhost/verify/7?signature=abc&expires=9"]
    );
    assert_eq!(mail.extracted_codes, ["482913"]);

    let trace = store.latest_request_trace().expect("the request was captured");
    assert_eq!(mail.trace_id.as_deref(), Some(trace.id.as_str()));
    assert_eq!(trace.mail_count, 1);

    // The application's own log line is kept, and the mailer's preview of the email isn't repeated...
    let logs = store.list_logs(Some(&trace.id), None, None, 10);
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].message, "Sending the welcome email");
    assert_eq!(logs[0].fields.get("user.id"), Some(&json!(7)));
}

#[laravel::test(app = create)]
async fn cache_reads_are_captured_as_hits_and_misses(app: Application) {
    let (store, _capturing) = capture(&app).await;

    app.get("/cached").await.assert_ok().assert_see("42 42");

    let trace = store.latest_request_trace().expect("the request was captured");
    assert_eq!((trace.cache_hits, trace.cache_misses), (1, 1));
    let operations = store.list_cache(Some(&trace.id), 10);
    assert!(
        operations
            .iter()
            .all(|operation| operation.key.as_deref() == Some("answer"))
    );
}

#[laravel::test(app = create)]
async fn studios_own_requests_arent_captured(app: Application) {
    let (store, _capturing) = capture(&app).await;

    app.get("/studio/api/overview").await.assert_ok();
    app.get("/studio").await.assert_ok();

    assert!(store.list_traces(&TraceFilter::default(), 10).is_empty());
    assert!(store.list_queries(&QueryFilter::default(), 10).is_empty());
}

#[laravel::test(app = create)]
async fn the_api_serves_what_was_captured(app: Application) {
    let (store, _capturing) = capture(&app).await;
    app.get("/posts").await.assert_ok();
    app.get("/boom").await.assert_status(500);
    let posts = store
        .list_traces(
            &TraceFilter {
                search: Some("/posts"),
                ..TraceFilter::default()
            },
            1,
        )
        .remove(0);

    let traces = app.get("/studio/api/traces?status=5xx").await.assert_ok().json();
    assert_eq!(traces["traces"].as_array().map(Vec::len), Some(1));
    assert_eq!(traces["traces"][0]["name"], "GET /boom");

    let trace = app
        .get(format!("/studio/api/traces/{}", posts.id))
        .await
        .assert_ok()
        .json();
    assert_eq!(trace["trace"]["query_count"], 11);
    assert_eq!(trace["queries"].as_array().map(Vec::len), Some(11));
    app.get("/studio/api/traces/nope").await.assert_status(404);

    let queries = app.get("/studio/api/queries?duplicates=true").await.assert_ok().json();
    assert_eq!(queries["queries"].as_array().map(Vec::len), Some(4));

    let overview = app.get("/studio/api/overview").await.assert_ok().json();
    assert_eq!(overview["total_requests"], 2);
    assert_eq!(overview["total_errors"], 1);
    assert_eq!(overview["diagnostics"]["status"], "critical");

    app.post("/studio/api/clear").await.assert_ok();
    assert!(store.list_traces(&TraceFilter::default(), 10).is_empty());
    assert!(store.list_exceptions(None, 10).is_empty());
}
