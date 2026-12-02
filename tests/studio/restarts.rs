//! Telling the problems that the code running now has shown from the ones an earlier run of the
//! application left behind.
//!
//! A change to the code restarts the application, and the journal brings back what the last run
//! captured. A record from before the store was made stands in for that here.

use std::collections::BTreeMap;

use laravel::config::Env;
use laravel::testing::prelude::*;
use laravel_rust_studio::store::now_ms;
use laravel_rust_studio::types::{ExceptionRecord, HttpClientRecord, QueryRecord, TraceKind, TraceRecord};
use laravel_rust_studio::{StudioConfig, StudioStore};

use crate::app::{capture, create};

const MINUTE: i64 = 60_000;

fn store() -> StudioStore {
    StudioStore::new(StudioConfig::from_env(&Env::default()))
}

fn error(message: &str, timestamp_ms: i64) -> ExceptionRecord {
    ExceptionRecord {
        id: timestamp_ms.unsigned_abs(),
        trace_id: None,
        error_type: "app::imports::ImportFailed".to_owned(),
        message: message.to_owned(),
        location: Some("src/imports.rs:12:5".to_owned()),
        causes: Vec::new(),
        context: BTreeMap::new(),
        method: None,
        path: None,
        route: None,
        timestamp_ms,
    }
}

fn request(id: &str, name: &str, started_at_ms: i64, duration_ms: f64) -> TraceRecord {
    TraceRecord {
        id: id.to_owned(),
        kind: TraceKind::Request,
        name: name.to_owned(),
        process: String::new(),
        pid: 0,
        method: Some("GET".to_owned()),
        path: name.strip_prefix("GET ").map(str::to_owned),
        route: None,
        status_code: Some(200),
        duration_ms,
        responded_ms: None,
        started_at_ms,
        finished_at_ms: started_at_ms + duration_ms as i64,
        is_error: false,
        error: None,
        query_count: 0,
        total_query_ms: 0.0,
        duplicate_query_count: 0,
        slow_query_count: 0,
        cache_hits: 0,
        cache_misses: 0,
        http_client_count: 0,
        mail_count: 0,
        log_count: 0,
        exception_count: 0,
        workflow_run_id: None,
        workflow_name: None,
        job_id: None,
        job_name: None,
        queue: None,
        fields: BTreeMap::new(),
        spans: Vec::new(),
        dropped_spans: 0,
    }
}

/// A read that the trace `trace` ran from `location`.
fn query(trace: &str, sql: &str, location: &str, started_at_ms: i64, duration_ms: f64) -> QueryRecord {
    QueryRecord {
        id: 0,
        trace_id: Some(trace.to_owned()),
        sql: sql.to_owned(),
        normalized_sql: sql.to_owned(),
        operation: Some("SELECT".to_owned()),
        table: None,
        connection: "sqlite".to_owned(),
        driver: "sqlite".to_owned(),
        duration_ms,
        is_slow: false,
        is_write: false,
        joined_transaction: false,
        bindings: Vec::new(),
        location: Some(location.to_owned()),
        vendor: None,
        read_back: false,
        started_at_ms,
        is_error: false,
        error: None,
    }
}

#[test]
fn what_only_an_earlier_run_showed_is_set_apart() {
    let store = store();
    let earlier = now_ms() - 5 * MINUTE;
    // An N+1 query, a slow query, a slow request, an error, and a failed outgoing request...
    for _ in 0..3 {
        let lookup = "select * from authors where id = ?";
        store.record_query(query("earlier", lookup, "src/posts.rs:54:22", earlier, 0.4));
    }
    store.record_query(query(
        "earlier",
        "select * from reports",
        "src/reports.rs:9:5",
        earlier,
        950.0,
    ));
    store.record_trace(request("earlier", "GET /reports", earlier, 1_200.0));
    store.record_exception(error("the importer gave up", earlier));
    store.record_http_client(HttpClientRecord {
        id: 1,
        trace_id: None,
        method: "GET".to_owned(),
        url: "https://gateway.test/charges".to_owned(),
        host: None,
        status: Some(503),
        duration_ms: 20.0,
        retries: 0,
        is_error: true,
        error: None,
        timestamp_ms: earlier,
    });

    let report = store.report(store.diagnose_telemetry(), Vec::new());

    assert_eq!(report.status, "healthy");
    assert_eq!(
        (report.issue_count, report.critical_count, report.warning_count),
        (0, 0, 0)
    );
    let mut categories: Vec<&str> = report
        .before_restart
        .iter()
        .map(|issue| issue.category.as_str())
        .collect();
    assert_eq!(categories[0], "exception", "the worst still comes first");
    categories.sort_unstable();
    assert_eq!(
        categories,
        [
            "exception",
            "http_client_error",
            "n_plus_one",
            "slow_query",
            "slow_request"
        ]
    );
    assert!(
        report
            .before_restart
            .iter()
            .all(|issue| issue.last_seen_ms == Some(earlier)),
        "{:?}",
        report.before_restart
    );
    assert_eq!(
        report.traces_since_start, 0,
        "nothing has run since, so nothing is known of the code that runs now"
    );

    // A request since the restart that went well is something to go by...
    store.record_trace(request("latest", "GET /reports", now_ms(), 12.0));
    let report = store.report(store.diagnose_telemetry(), Vec::new());
    assert_eq!(report.traces_since_start, 1);
    assert_eq!(report.before_restart.len(), 5);
}

#[test]
fn a_problem_this_run_showed_is_described_by_what_this_run_captured() {
    let store = store();
    let lookup = "select * from authors where id = ?";
    // An earlier run repeated the lookup twelve times in a request, and this run four times...
    let earlier = now_ms() - 5 * MINUTE;
    for _ in 0..12 {
        store.record_query(query("earlier", lookup, "src/posts.rs:54:22", earlier, 0.4));
    }
    store.record_trace(request("earlier", "GET /posts", earlier, 9.0));
    let now = now_ms();
    for _ in 0..4 {
        store.record_query(query("latest", lookup, "src/posts.rs:54:22", now, 0.4));
    }
    store.record_trace(request("latest", "GET /posts", now, 3.0));
    // And an error twice before, and once now...
    store.record_exception(error("the importer gave up", earlier));
    store.record_exception(error("the importer gave up", earlier + MINUTE));
    store.record_exception(error("the importer gave up", now));

    let report = store.report(store.diagnose_telemetry(), Vec::new());

    assert!(report.before_restart.is_empty(), "{:?}", report.before_restart);
    assert_eq!(report.status, "critical");
    assert_eq!(report.issue_count, 2);
    let error = &report.issues[0];
    assert_eq!(error.title, "ImportFailed: the importer gave up");
    assert_eq!(error.last_seen_ms, Some(now));
    let repeated = &report.issues[1];
    assert!(repeated.title.contains("ran 4×"), "{}", repeated.title);
    assert_eq!(repeated.trace_id.as_deref(), Some("latest"));
    assert_eq!(repeated.last_seen_ms, Some(now));
}

#[test]
fn an_earlier_runs_problems_dont_crowd_out_this_runs() {
    let store = store();
    let earlier = now_ms() - 5 * MINUTE;
    // Six lookups that an earlier run repeated more often than this run repeats its one, and six
    // statements that took it longer than this run's slow one takes. A report holds five N+1
    // queries and four slow queries at most...
    for table in ["a", "b", "c", "d", "e", "f"] {
        let lookup = format!("select * from {table} where id = ?");
        for _ in 0..10 {
            store.record_query(query("earlier", &lookup, &format!("src/{table}.rs:1:1"), earlier, 0.4));
        }
        let all = format!("select * from {table}");
        store.record_query(query("earlier", &all, &format!("src/{table}.rs:9:9"), earlier, 900.0));
    }
    store.record_trace(request("earlier", "GET /dashboard", earlier, 30.0));
    let now = now_ms();
    for _ in 0..3 {
        let lookup = "select * from authors where id = ?";
        store.record_query(query("latest", lookup, "src/posts.rs:54:22", now, 0.4));
    }
    store.record_query(query("latest", "select * from posts", "src/posts.rs:50:60", now, 150.0));
    store.record_trace(request("latest", "GET /posts", now, 3.0));

    let report = store.report(store.diagnose_telemetry(), Vec::new());

    let of = |issues: &[laravel_rust_studio::types::DiagnosticIssue], category: &str| {
        issues.iter().filter(|issue| issue.category == category).count()
    };
    assert_eq!(
        (of(&report.issues, "n_plus_one"), of(&report.issues, "slow_query")),
        (1, 1)
    );
    assert!(
        report
            .issues
            .iter()
            .all(|issue| issue.trace_id.as_deref() == Some("latest"))
    );
    assert_eq!(
        (
            of(&report.before_restart, "n_plus_one"),
            of(&report.before_restart, "slow_query")
        ),
        (4, 3)
    );
}

#[laravel::test(app = create)]
async fn a_report_sets_apart_what_was_seen_before_the_restart(app: Application) {
    let (store, _capturing) = capture(&app).await;
    store.record_exception(error("the importer gave up", now_ms() - 5 * MINUTE));

    // Nothing has run since the restart, so the code that runs now has shown nothing either way...
    app.get("/studio/api/agent/diagnose")
        .await
        .assert_ok()
        .assert_json_path("status", "healthy")
        .assert_json_path("issue_count", 0)
        .assert_json_path("traces_since_start", 0)
        .assert_json_count_at("before_restart", 1)
        .assert_json_path("before_restart.0.category", "exception")
        .assert_json_path_where("before_restart.0.last_seen_ms", |seen: i64| {
            seen < now_ms() - 4 * MINUTE
        });
    app.get("/studio/api/agent/diagnose?format=markdown")
        .await
        .assert_ok()
        .assert_see_in_order(&[
            "# Diagnostics — HEALTHY (0 critical, 0 warnings)\n\n",
            "No request or job has been captured since the server restarted.\n",
            "\n## Before the server restarted ",
            ", and not seen since\n",
            "1. **CRITICAL** [exception] at `src/imports.rs:12:5`: ImportFailed: the importer gave up — 5m ago\n",
        ]);

    // A request that went well is something to go by...
    app.get("/hello/taylor").await.assert_ok();
    app.get("/studio/api/agent/diagnose?format=markdown")
        .await
        .assert_see("None found in the 1 request or job captured since the server restarted.\n");

    // And a problem the code that runs now shows is the one that counts...
    app.get("/boom").await.assert_status(500);
    app.get("/studio/api/agent/diagnose?format=markdown")
        .await
        .assert_see_in_order(&[
            "# Diagnostics — CRITICAL (1 critical, 0 warnings)\n\n",
            "1. **CRITICAL** [exception] at `tests/studio/app.rs:",
            "ReportFailed: the report couldn't be built — ",
            "\n## Before the server restarted ",
            "2. **CRITICAL** [exception] at `src/imports.rs:12:5`",
        ])
        .assert_dont_see("captured since the server restarted");
    app.get("/studio/api/agent/summary?format=markdown")
        .await
        .assert_see_in_order(&[
            "— CRITICAL\n",
            "\n## Problems (1)\n",
            "1. **CRITICAL** [exception] at `tests/studio/app.rs:",
            "\n### Before the server restarted ",
            "2. **CRITICAL** [exception] at `src/imports.rs:12:5`",
            "\n## Latest requests\n",
        ]);
    app.get("/studio/api/overview")
        .await
        .assert_json_path("diagnostics.status", "critical")
        .assert_json_path("diagnostics.issue_count", 1)
        .assert_json_count_at("diagnostics.before_restart", 1);
}

#[laravel::test(app = create)]
async fn a_problem_seen_again_since_the_restart_is_reported_once(app: Application) {
    let (store, _capturing) = capture(&app).await;
    // The error the `/boom` route raises, as the last run of the application raised it twice...
    for minutes in [6, 5] {
        store.record_exception(error("the report couldn't be built", now_ms() - minutes * MINUTE));
    }

    app.get("/boom").await.assert_status(500);

    app.get("/studio/api/agent/diagnose")
        .await
        .assert_ok()
        .assert_json_path("issue_count", 1)
        .assert_json_count_at("before_restart", 0)
        // This run raised it once, however often the last one did...
        .assert_json_path("issues.0.title", "ReportFailed: the report couldn't be built")
        .assert_json_path_where("issues.0.last_seen_ms", |seen: i64| seen > now_ms() - MINUTE);
}

#[laravel::test(app = create)]
async fn since_narrows_a_report_to_what_was_seen_lately(app: Application) {
    let (store, _capturing) = capture(&app).await;
    store.record_exception(error("the importer gave up", now_ms() - 5 * MINUTE));
    app.get("/boom").await.assert_status(500);

    app.get("/studio/api/agent/diagnose?since=600")
        .await
        .assert_ok()
        .assert_json_path("issue_count", 1)
        .assert_json_count_at("before_restart", 1);
    app.get("/studio/api/agent/diagnose?since=60")
        .await
        .assert_ok()
        .assert_json_path("issue_count", 1)
        .assert_json_path("issues.0.category", "exception")
        .assert_json_count_at("before_restart", 0);

    // A number of seconds that no time span can be counts as not given...
    for since in ["nan", "-60", "inf", "soon"] {
        app.get(format!("/studio/api/agent/diagnose?since={since}"))
            .await
            .assert_ok()
            .assert_json_path("issue_count", 1)
            .assert_json_count_at("before_restart", 1);
    }

    let diagnose = |arguments: serde_json::Value| {
        app.post("/studio/mcp").json(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": "studio_diagnose", "arguments": arguments },
        }))
    };
    diagnose(json!({}))
        .await
        .assert_json_path_where("result.content.0.text", |text: String| {
            text.contains("\n## Before the server restarted ") && text.contains("the importer gave up — 5m ago")
        });
    diagnose(json!({ "since": 60 }))
        .await
        .assert_json_path("result.isError", false)
        .assert_json_path_where("result.content.0.text", |text: String| {
            text.contains("the report couldn't be built") && !text.contains("the importer gave up")
        });
}
