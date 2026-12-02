//! Processes sharing what they capture through the journal.

use std::collections::BTreeMap;

use laravel::config::Env;
use laravel_rust_studio::types::{
    ExceptionRecord, MailRecord, StudioEvent, TraceKind, TraceRecord, WorkflowActivityRecord,
};
use laravel_rust_studio::{StudioConfig, StudioStore, TraceFilter};

fn config() -> StudioConfig {
    StudioConfig::from_env(&Env::default())
}

/// Two stores on one directory stand in for a web server and a queue worker.
fn two_processes(dir: &std::path::Path) -> (StudioStore, StudioStore) {
    (
        StudioStore::with_journal(config(), dir),
        StudioStore::with_journal(config(), dir),
    )
}

fn trace(id: &str, finished_at_ms: i64) -> TraceRecord {
    TraceRecord {
        id: id.to_owned(),
        kind: TraceKind::Job,
        name: "reports.send".to_owned(),
        process: String::new(),
        pid: 0,
        method: None,
        path: None,
        route: None,
        status_code: None,
        duration_ms: 12.5,
        responded_ms: None,
        started_at_ms: finished_at_ms - 12,
        finished_at_ms,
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
        job_name: Some("reports.send".to_owned()),
        queue: Some("default".to_owned()),
        fields: BTreeMap::new(),
        spans: Vec::new(),
        dropped_spans: 0,
    }
}

fn mail(message_id: &str, timestamp_ms: i64) -> MailRecord {
    MailRecord {
        id: 1,
        message_id: message_id.to_owned(),
        trace_id: None,
        kind: "mail".to_owned(),
        mailer: Some("log".to_owned()),
        transport: Some("log".to_owned()),
        from: None,
        to: Some("taylor@example.com".to_owned()),
        cc: None,
        bcc: None,
        subject: Some("Your report".to_owned()),
        text: Some("Download it: https://app.test/reports/7".to_owned()),
        html: None,
        attachments: 0,
        extracted_urls: Vec::new(),
        extracted_codes: Vec::new(),
        timestamp_ms,
        is_error: false,
        error: None,
    }
}

#[test]
fn one_process_reads_what_another_captured() {
    let dir = tempfile::tempdir().unwrap();
    let (server, worker) = two_processes(dir.path());

    worker.record_trace(trace("worker-trace", 2_000));
    worker.upsert_mail(mail("message-1", 2_001));
    server.record_trace(trace("server-trace", 1_000));

    assert_eq!(server.sync(), 2);

    let traces = server.list_traces(&TraceFilter::default(), 10);
    let ids: Vec<&str> = traces.iter().map(|trace| trace.id.as_str()).collect();
    assert_eq!(
        ids,
        ["worker-trace", "server-trace"],
        "newest first, whichever process captured it"
    );
    let mail = server.latest_mail().expect("the worker's email reached the server");
    assert_eq!(mail.extracted_urls, ["https://app.test/reports/7"]);

    // Nothing new, and a process never reads its own records back...
    std::thread::sleep(std::time::Duration::from_millis(250));
    assert_eq!(server.sync(), 0);
    assert_eq!(server.list_traces(&TraceFilter::default(), 10).len(), 2);
    std::thread::sleep(std::time::Duration::from_millis(250));
    assert_eq!(worker.sync(), 1, "the worker reads the server's trace, and not its own");
}

#[test]
fn the_journals_directory_keeps_itself_out_of_git() {
    let dir = tempfile::tempdir().unwrap();
    let journal = dir.path().join("studio");
    let server = StudioStore::with_journal(config(), &journal);
    server.record_trace(trace("server-trace", 1_000));

    assert_eq!(std::fs::read_to_string(journal.join(".gitignore")).unwrap(), "*\n");
}

#[test]
fn a_restarted_process_finds_what_the_last_run_left() {
    let dir = tempfile::tempdir().unwrap();
    let before = StudioStore::with_journal(config(), dir.path());
    before.record_trace(trace("before-the-restart", 1_000));
    before.record_exception(ExceptionRecord {
        id: 7,
        trace_id: Some("before-the-restart".to_owned()),
        error_type: "app::ReportFailed".to_owned(),
        message: "the report couldn't be built".to_owned(),
        location: Some("src/reports.rs:12:5".to_owned()),
        causes: Vec::new(),
        context: BTreeMap::new(),
        method: None,
        path: None,
        route: None,
        timestamp_ms: 1_001,
    });
    drop(before);

    let after = StudioStore::with_journal(config(), dir.path());
    let mut events = after.subscribe();
    assert_eq!(after.sync(), 2);

    assert!(after.get_trace("before-the-restart").is_some());
    assert_eq!(after.latest_exception().map(|exception| exception.id), Some(7));
    assert!(
        events.try_recv().is_err(),
        "history loads quietly, without flooding the live stream"
    );

    // The error the last run reported is a problem this run hasn't shown...
    let report = after.report(after.diagnose_telemetry(), Vec::new());
    assert_eq!((report.status.as_str(), report.issue_count), ("healthy", 0));
    assert_eq!(report.before_restart.len(), 1);
    assert_eq!(report.before_restart[0].last_seen_ms, Some(1_001));
}

#[test]
fn records_from_another_process_are_announced_as_they_arrive() {
    let dir = tempfile::tempdir().unwrap();
    let (server, worker) = two_processes(dir.path());
    assert_eq!(server.sync(), 0);
    let mut events = server.subscribe();

    std::thread::sleep(std::time::Duration::from_millis(250));
    worker.record_trace(trace("from-the-worker", 5_000));
    assert_eq!(server.sync(), 1);

    match events.try_recv() {
        Ok(StudioEvent::Trace(trace)) => assert_eq!(trace.id, "from-the-worker"),
        other => panic!("expected the worker's trace, got {other:?}"),
    }
}

#[test]
fn a_message_described_in_parts_is_one_message_in_every_process() {
    let dir = tempfile::tempdir().unwrap();
    let (server, worker) = two_processes(dir.path());

    // The log mailer writes an email's text and its HTML as two log lines...
    worker.upsert_mail(mail("message-1", 1_000));
    worker.upsert_mail(MailRecord {
        text: None,
        subject: None,
        html: Some("<a href=\"https://app.test/reports/7\">Download</a>".to_owned()),
        ..mail("message-1", 1_001)
    });
    server.sync();

    for store in [&worker, &server] {
        let mails = store.list_mails(None, None, 10);
        assert_eq!(mails.len(), 1);
        assert_eq!(mails[0].subject.as_deref(), Some("Your report"));
        assert!(mails[0].html.is_some() && mails[0].text.is_some());
    }
}

#[test]
fn clearing_empties_every_processs_journal() {
    let dir = tempfile::tempdir().unwrap();
    let (server, worker) = two_processes(dir.path());
    worker.record_trace(trace("old", 1_000));
    server.sync();

    server.clear();
    assert!(server.list_traces(&TraceFilter::default(), 10).is_empty());

    // The worker keeps appending to its emptied file, and the server keeps reading it...
    worker.record_trace(trace("new", 2_000));
    std::thread::sleep(std::time::Duration::from_millis(250));
    assert_eq!(server.sync(), 1);
    let traces = server.list_traces(&TraceFilter::default(), 10);
    assert_eq!(traces.len(), 1);
    assert_eq!(traces[0].id, "new");

    let restarted = StudioStore::with_journal(config(), dir.path());
    restarted.sync();
    assert!(
        restarted.get_trace("old").is_none(),
        "what was cleared stays cleared after a restart"
    );
}

#[test]
fn a_runs_ending_isnt_taken_back_by_its_last_advance() {
    let store = StudioStore::new(config());
    let activity = |status: &str, updated_at_ms: i64| WorkflowActivityRecord {
        run_id: "run-1".to_owned(),
        workflow: "orders.charge".to_owned(),
        status: status.to_owned(),
        error: None,
        updated_at_ms,
    };

    store.record_workflow_activity(activity("advanced", 1_000));
    store.record_workflow_activity(activity("completed", 2_000));
    // The span of the advance that completed the run closes a moment after the run's event...
    store.record_workflow_activity(activity("advanced", 2_001));

    let seen = store.list_workflow_activity(10);
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].status, "completed");

    // A retried run advances again, long after it failed...
    store.record_workflow_activity(activity("failed", 10_000));
    store.record_workflow_activity(activity("advanced", 60_000));
    assert_eq!(store.list_workflow_activity(10)[0].status, "advanced");
}

#[test]
fn a_store_without_a_journal_keeps_to_itself() {
    let store = StudioStore::new(config());
    store.record_trace(trace("only-here", 1_000));

    assert_eq!(store.sync(), 0);
    assert_eq!(store.journal_dir(), None);
    assert_eq!(store.list_traces(&TraceFilter::default(), 10).len(), 1);
}

#[test]
fn the_buffers_keep_only_the_newest_records() {
    let mut config = config();
    config.max_traces = 3;
    let dir = tempfile::tempdir().unwrap();
    let worker = StudioStore::with_journal(config.clone(), dir.path());
    let server = StudioStore::with_journal(config, dir.path());

    for number in 1..=5 {
        worker.record_trace(trace(&format!("trace-{number}"), number * 1_000));
    }
    server.record_trace(trace("trace-0", 500));
    server.sync();

    let ids: Vec<String> = server
        .list_traces(&TraceFilter::default(), 10)
        .into_iter()
        .map(|trace| trace.id)
        .collect();
    assert_eq!(ids, ["trace-5", "trace-4", "trace-3"]);
}
