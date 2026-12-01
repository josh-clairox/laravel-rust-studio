//! The `tracing` layer that turns Laravel's own spans and log lines into Studio's traces, queries,
//! cache operations, outgoing requests, mail previews, exceptions, and logs. Laravel already
//! instruments requests, jobs, workflows, queries, and the rest, so an application needs no
//! instrumentation of its own.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::Value;
use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::{Event, Level, Metadata, Subscriber};
use tracing_subscriber::Layer;
use tracing_subscriber::layer::Context;
use tracing_subscriber::registry::LookupSpan;

use crate::store::{StudioStore, clean_location, normalize_sql, now_ms, parse_sql_op_table, round_ms, sort_spans};
use crate::types::{
    CacheRecord, ExceptionRecord, HttpClientRecord, LogRecord, MailRecord, QueryRecord, SpanCategory, SpanRecord,
    TraceKind, TraceRecord, WorkflowActivityRecord,
};

const UNTRACED_TARGET: &str = "laravel::untraced";
const REQUEST_TARGET: &str = "laravel::request";
const DB_TARGET: &str = "laravel::db";
const CACHE_TARGET: &str = "laravel::cache";
const REDIS_TARGET: &str = "laravel::redis";
const HTTP_CLIENT_TARGET: &str = "laravel::http::client";
const QUEUE_TARGET: &str = "laravel::queue";
const WORKFLOW_TARGET: &str = "laravel::workflow";
const MAIL_TARGET: &str = "laravel::mail";
const SMS_TARGET: &str = "laravel::sms";
const COMMAND_TARGET: &str = "laravel::console";
const SCHEDULE_TARGET: &str = "laravel::schedule";
const TICK_TARGET: &str = "laravel::tick";
const ERRORS_TARGET: &str = "laravel::errors";

/// How many spans Studio keeps of one trace. A job that runs a query for each of a hundred
/// thousand rows would otherwise become one trace of that many spans.
const MAX_SPANS: usize = 2000;

/// How long a response's body goes on after its handler answered before Studio calls the response
/// a stream, in milliseconds.
const STREAMED_FOR_MS: f64 = 100.0;

/// The status Laravel's request line gives a request whose client left before the response's
/// body ended, after nginx.
const CLIENT_CLOSED_REQUEST: u16 = 499;

/// Whether a request that matched no route was answered with a file: it asked for a path that
/// ends in a file name, such as `/favicon.ico` or `/build/assets/app-4f2a.js`, and it didn't
/// fail. A file that's missing stays, since a `404` is worth seeing.
fn is_file_request(method: Option<&str>, path: Option<&str>, status: Option<u16>) -> bool {
    let named_as_a_file = path
        .and_then(|path| path.rsplit('/').next())
        .is_some_and(|name| !name.starts_with('.') && name.contains('.'));

    matches!(method, Some("GET" | "HEAD")) && named_as_a_file && status.is_some_and(|status| status < 400)
}

/// Marks a span Studio leaves out, with everything inside it: Studio's own requests, and the
/// framework's bookkeeping, such as a queue worker polling for jobs.
#[derive(Debug, Clone, Copy)]
struct Ignored;

/// What a root span gathers from the spans and events inside it, until it closes and becomes a
/// [`TraceRecord`].
struct TraceAccumulator {
    trace_id: String,
    kind: TraceKind,
    started_at: Instant,
    started_at_ms: i64,
    next_span: u64,
    status_code: Option<u16>,
    /// When the response was handed over to be sent, since the request began.
    responded_ms: Option<f64>,
    reported_duration_ms: Option<f64>,
    is_error: bool,
    error: Option<String>,
    workflow_run_id: Option<String>,
    workflow_name: Option<String>,
    job_id: Option<String>,
    job_name: Option<String>,
    queue: Option<String>,
    cache_hits: usize,
    cache_misses: usize,
    http_client_count: usize,
    mail_count: usize,
    log_count: usize,
    exception_count: usize,
    spans: Vec<SpanRecord>,
    dropped_spans: usize,
}

/// What Studio keeps on each span it captures.
struct SpanData {
    /// The span's number within its trace, or 0 outside a trace.
    number: u64,
    parent: Option<u64>,
    is_root: bool,
    trace_id: Option<String>,
    trace: Option<Arc<Mutex<TraceAccumulator>>>,
    name: &'static str,
    target: String,
    level: &'static str,
    category: SpanCategory,
    started_at: Instant,
    started_at_ms: i64,
    fields: BTreeMap<String, Value>,
    cache_hit: Option<bool>,
}

/// Captures the application's spans and log lines into a [`StudioStore`].
/// [`StudioServiceProvider`](crate::StudioServiceProvider) installs it.
#[derive(Clone)]
pub struct StudioLayer {
    store: StudioStore,
}

impl StudioLayer {
    /// A layer that captures into `store`.
    #[must_use]
    pub const fn new(store: StudioStore) -> Self {
        Self { store }
    }
}

impl fmt::Debug for StudioLayer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("StudioLayer").finish_non_exhaustive()
    }
}

impl<S> Layer<S> for StudioLayer
where
    S: Subscriber + for<'lookup> LookupSpan<'lookup>,
{
    fn on_new_span(&self, attributes: &Attributes<'_>, id: &Id, ctx: Context<'_, S>) {
        let metadata = attributes.metadata();
        let target = metadata.target();
        let Some(span) = ctx.span(id) else {
            return;
        };
        let ignore = |span: &tracing_subscriber::registry::SpanRef<'_, S>| {
            span.extensions_mut().insert(Ignored);
            self.store.register_active_span(id.into_u64(), None, true, false);
        };

        if target == UNTRACED_TARGET || *metadata.level() > Level::DEBUG {
            return ignore(&span);
        }

        let mut parent_trace = None;
        let mut parent_number = None;
        if let Some(parent) = span.parent() {
            let extensions = parent.extensions();
            if extensions.get::<Ignored>().is_some() {
                drop(extensions);
                return ignore(&span);
            }
            if let Some(parent) = extensions.get::<SpanData>() {
                parent_trace.clone_from(&parent.trace);
                parent_number = Some(parent.number).filter(|number| *number > 0);
            }
        }

        let mut fields = FieldMap::default();
        attributes.record(&mut fields);
        let mut fields = fields.0;

        // Studio's own requests would bury the application's...
        if target == REQUEST_TARGET
            && field(&fields, "path").is_some_and(|path| self.store.config().should_ignore_path(path))
        {
            return ignore(&span);
        }

        let category = categorize(target, metadata.name());
        let started_at = Instant::now();
        let started_at_ms = now_ms();

        let (is_root, trace, trace_id, number) = if let Some(trace) = parent_trace {
            let (trace_id, number) = match trace.lock() {
                Ok(mut accumulator) => {
                    accumulator.next_span += 1;
                    // A workflow advances inside a queued job, and the trace is about the workflow...
                    if category == SpanCategory::Workflow {
                        accumulator.kind = TraceKind::Workflow;
                        accumulator.workflow_run_id = field(&fields, "workflow.run").map(str::to_owned);
                        accumulator.workflow_name = field(&fields, "workflow.name").map(str::to_owned);
                    }
                    (accumulator.trace_id.clone(), accumulator.next_span)
                }
                Err(_) => (String::new(), 0),
            };
            (false, Some(trace), Some(trace_id), number)
        } else if let Some(kind) = root_kind(target, metadata.name()) {
            // A request's ID is its trace's ID, so a response's `X-Request-Id` header finds its trace...
            let trace_id = field(&fields, "id")
                .filter(|_| kind == TraceKind::Request)
                .map_or_else(|| uuid::Uuid::now_v7().simple().to_string(), str::to_owned);
            let accumulator = TraceAccumulator {
                trace_id: trace_id.clone(),
                kind,
                started_at,
                started_at_ms,
                next_span: 1,
                status_code: None,
                responded_ms: None,
                reported_duration_ms: None,
                is_error: false,
                error: None,
                workflow_run_id: field(&fields, "workflow.run").map(str::to_owned),
                workflow_name: field(&fields, "workflow.name").map(str::to_owned),
                job_id: field(&fields, "id")
                    .filter(|_| kind == TraceKind::Job)
                    .map(str::to_owned),
                job_name: field(&fields, "job").map(str::to_owned),
                queue: field(&fields, "queue").map(str::to_owned),
                cache_hits: 0,
                cache_misses: 0,
                http_client_count: 0,
                mail_count: 0,
                log_count: 0,
                exception_count: 0,
                spans: Vec::new(),
                dropped_spans: 0,
            };
            (true, Some(Arc::new(Mutex::new(accumulator))), Some(trace_id), 1)
        } else {
            (false, None, None, 0)
        };

        self.store
            .register_active_span(id.into_u64(), trace_id.clone(), false, category == SpanCategory::Db);
        fields.retain(|name, _| !is_noise(name));

        span.extensions_mut().insert(SpanData {
            number,
            parent: parent_number.filter(|_| !is_root),
            is_root,
            trace_id,
            trace,
            name: metadata.name(),
            target: target.to_owned(),
            level: level_name(*metadata.level()),
            category,
            started_at,
            started_at_ms,
            fields,
            cache_hit: None,
        });
    }

    fn on_record(&self, id: &Id, values: &Record<'_>, ctx: Context<'_, S>) {
        let Some(span) = ctx.span(id) else {
            return;
        };
        let mut extensions = span.extensions_mut();
        let Some(data) = extensions.get_mut::<SpanData>() else {
            return;
        };

        let mut recorded = FieldMap::default();
        values.record(&mut recorded);
        let recorded = recorded.0;

        if let Some(hit) = recorded.get("cache.hit").and_then(Value::as_bool) {
            data.cache_hit = Some(hit);
        }
        if data.is_root
            && let Some(trace) = &data.trace
            && let Ok(mut accumulator) = trace.lock()
        {
            if let Some(status) = recorded.get("http.response.status_code").and_then(as_status) {
                accumulator.status_code = Some(status);
                accumulator.is_error |= status >= 500;
                // The handler has answered, and all that's left is to send the response's body...
                accumulator.responded_ms = Some(round_ms(accumulator.started_at.elapsed().as_secs_f64() * 1000.0));
            }
            accumulator.is_error |= field(&recorded, "otel.status_code") == Some("error");
        }

        data.fields.extend(
            recorded
                .into_iter()
                .filter(|(name, _)| !is_noise(name) || name == "otel.status_code"),
        );
    }

    fn on_event(&self, event: &Event<'_>, ctx: Context<'_, S>) {
        let metadata = event.metadata();
        let target = metadata.target();

        // What the event happened inside: its trace, and the request, if any...
        let mut trace_id = None;
        let mut span_number = None;
        let mut trace = None;
        let mut request: (Option<String>, Option<String>, Option<String>) = (None, None, None);
        if let Some(scope) = ctx.event_scope(event) {
            for span in scope {
                let extensions = span.extensions();
                if extensions.get::<Ignored>().is_some() {
                    return;
                }
                let Some(data) = extensions.get::<SpanData>() else {
                    continue;
                };
                if span_number.is_none() && data.number > 0 {
                    span_number = Some(data.number);
                }
                if trace_id.is_none() {
                    trace_id.clone_from(&data.trace_id);
                    trace.clone_from(&data.trace);
                }
                if data.target == REQUEST_TARGET {
                    request = (
                        field(&data.fields, "method").map(str::to_owned),
                        field(&data.fields, "path").map(str::to_owned),
                        field(&data.fields, "route").map(str::to_owned),
                    );
                }
            }
        }

        let mut fields = FieldMap::default();
        event.record(&mut fields);
        let mut fields = fields.0;
        let message = match fields.remove("message") {
            Some(Value::String(message)) => message,
            Some(other) => other.to_string(),
            None => String::new(),
        };

        // The line a request ends with carries its status and its duration...
        if target == REQUEST_TARGET
            && let Some(status) = fields.get("status").and_then(as_status)
        {
            if let Some(trace) = &trace
                && let Ok(mut accumulator) = trace.lock()
            {
                // The line says 499 whenever the body's end wasn't read, which is how a file and
                // an event stream end too. The status the response was given says more...
                if status != CLIENT_CLOSED_REQUEST || accumulator.status_code.is_none() {
                    accumulator.status_code = Some(status);
                    accumulator.is_error |= status >= 500;
                }
                accumulator.reported_duration_ms = fields.get("duration_ms").and_then(Value::as_f64);
            }
            return;
        }

        if target == CACHE_TARGET && matches!(message.as_str(), "Cache hit" | "Cache missed") {
            if let Some(span) = ctx.event_span(event)
                && let Some(data) = span.extensions_mut().get_mut::<SpanData>()
            {
                data.cache_hit = Some(message == "Cache hit");
            }
            return;
        }
        if target == CACHE_TARGET && *metadata.level() >= Level::DEBUG {
            return;
        }

        // The `log` mailer and SMS sender write each message to the log instead of sending it,
        // which is where a message's body can be read...
        let logged_mail = target == MAIL_TARGET && matches!(message.as_str(), "Mail logged" | "Mail logged HTML");
        let logged_sms = target == SMS_TARGET && matches!(message.as_str(), "SMS logged" | "SMS logged text");
        if logged_mail || logged_sms {
            let text = |name: &str| {
                field(&fields, name)
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned)
            };
            self.store.upsert_mail(MailRecord {
                id: self.store.next_id(),
                message_id: text("id").unwrap_or_else(|| uuid::Uuid::now_v7().to_string()),
                trace_id,
                kind: if logged_sms { "sms" } else { "mail" }.to_owned(),
                mailer: Some("log".to_owned()),
                transport: Some("log".to_owned()),
                from: text("from"),
                to: text("to"),
                cc: text("cc"),
                bcc: text("bcc"),
                subject: text("subject"),
                text: text("text"),
                html: text("html"),
                attachments: fields.get("attachments").and_then(Value::as_u64).unwrap_or(0) as usize,
                extracted_urls: Vec::new(),
                extracted_codes: Vec::new(),
                timestamp_ms: now_ms(),
                is_error: false,
                error: None,
            });
            return;
        }

        // The error handler logs each failure it reports, with its type, location, and causes...
        if target == ERRORS_TARGET && *metadata.level() == Level::ERROR {
            let causes = match fields.get("causes") {
                Some(Value::Array(causes)) => causes
                    .iter()
                    .filter_map(|cause| cause.as_str().map(str::to_owned))
                    .collect(),
                Some(Value::String(causes)) => parse_causes(causes),
                _ => Vec::new(),
            };
            if let Some(trace) = &trace
                && let Ok(mut accumulator) = trace.lock()
            {
                accumulator.exception_count += 1;
                accumulator.is_error = true;
                accumulator.error.get_or_insert_with(|| message.clone());
            }

            self.store.record_exception(ExceptionRecord {
                id: self.store.next_id(),
                trace_id: trace_id.clone(),
                error_type: field(&fields, "type").unwrap_or("Error").to_owned(),
                message: message.clone(),
                location: field(&fields, "location").map(|location| clean_location(location).0),
                causes,
                context: BTreeMap::new(),
                method: request.0,
                path: request.1,
                route: request.2,
                timestamp_ms: now_ms(),
            });
        }

        // A line the `log` crate's bridge carried names its real target in a field...
        let bridged = target == "log";
        let target = fields
            .remove("log.target")
            .and_then(|target| target.as_str().map(str::to_owned))
            .filter(|_| bridged)
            .unwrap_or_else(|| target.to_owned());
        fields.retain(|name, _| !name.starts_with("log."));
        if !keeps_log(metadata, &target, bridged) {
            return;
        }

        if let Some(trace) = &trace
            && let Ok(mut accumulator) = trace.lock()
        {
            accumulator.log_count += 1;
        }
        self.store.record_log(LogRecord {
            id: self.store.next_id(),
            trace_id,
            span_id: span_number,
            level: level_name(*metadata.level()).to_owned(),
            target,
            message,
            fields,
            timestamp_ms: now_ms(),
        });
    }

    fn on_close(&self, id: Id, ctx: Context<'_, S>) {
        let enrichment = self.store.unregister_active_span(id.into_u64());
        let Some(span) = ctx.span(&id) else {
            return;
        };
        let Some(mut data) = span.extensions_mut().remove::<SpanData>() else {
            return;
        };

        let mut duration_ms = round_ms(data.started_at.elapsed().as_secs_f64() * 1000.0);
        let failed = field(&data.fields, "otel.status_code") == Some("error");
        data.fields.remove("otel.status_code");
        let mut error = None;
        let mut location = None;
        let mut vendor = None;
        let mut bindings = Vec::new();

        match data.category {
            SpanCategory::Db => {
                if let Some(enrichment) = enrichment {
                    data.fields.insert("db.query.text".to_owned(), enrichment.sql.into());
                    data.fields
                        .insert("db.connection".to_owned(), enrichment.connection.into());
                    location = Some(enrichment.location);
                    vendor = enrichment.vendor;
                    bindings = enrichment.bindings;
                    duration_ms = enrichment.duration_ms;
                } else if failed || !self.store.db_listener_active() {
                    // Query listeners hear of successful queries only, so a failed query, and every
                    // query of a build without the `database` feature, is recorded from its span,
                    // which has the statement with its values written as `?`...
                    self.record_query_from_span(&data, duration_ms, failed);
                }
            }
            SpanCategory::HttpClient => {
                let status = data.fields.get("status").and_then(as_status);
                let is_error = failed || status.is_some_and(|status| status >= 400);
                if is_error {
                    error =
                        Some(status.map_or_else(|| "the request failed".to_owned(), |status| format!("HTTP {status}")));
                }
                with(&data.trace, |trace| trace.http_client_count += 1);
                self.store.record_http_client(HttpClientRecord {
                    id: self.store.next_id(),
                    trace_id: data.trace_id.clone(),
                    method: field(&data.fields, "method").unwrap_or("GET").to_owned(),
                    url: field(&data.fields, "url").unwrap_or_default().to_owned(),
                    host: field(&data.fields, "server.address").map(str::to_owned),
                    status,
                    duration_ms,
                    retries: data
                        .fields
                        .get("http.request.resend_count")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                    is_error,
                    error: error.clone(),
                    timestamp_ms: data.started_at_ms,
                });
            }
            SpanCategory::Cache => {
                if let Some(hit) = data.cache_hit {
                    data.fields.insert("cache.hit".to_owned(), hit.into());
                }
                with(&data.trace, |trace| match data.cache_hit {
                    Some(true) => trace.cache_hits += 1,
                    Some(false) => trace.cache_misses += 1,
                    None => {}
                });
                self.store.record_cache(CacheRecord {
                    id: self.store.next_id(),
                    trace_id: data.trace_id.clone(),
                    operation: field(&data.fields, "operation").unwrap_or("cache").to_owned(),
                    store: field(&data.fields, "cache.store").unwrap_or("default").to_owned(),
                    key: field(&data.fields, "cache.key").map(str::to_owned),
                    hit: data.cache_hit,
                    duration_ms,
                    is_error: failed,
                    timestamp_ms: data.started_at_ms,
                });
            }
            SpanCategory::Mail if field(&data.fields, "operation") == Some("mail.send") => {
                with(&data.trace, |trace| trace.mail_count += 1);
                // A real transport logs no body, so the span is all there is to show of the email...
                self.store.upsert_mail(MailRecord {
                    id: self.store.next_id(),
                    message_id: field(&data.fields, "mail.message.id")
                        .map_or_else(|| uuid::Uuid::now_v7().to_string(), str::to_owned),
                    trace_id: data.trace_id.clone(),
                    kind: "mail".to_owned(),
                    mailer: field(&data.fields, "mail.mailer").map(str::to_owned),
                    transport: field(&data.fields, "mail.transport").map(str::to_owned),
                    from: None,
                    to: data
                        .fields
                        .get("mail.recipients")
                        .and_then(Value::as_u64)
                        .map(|count| format!("{count} recipient(s)")),
                    cc: None,
                    bcc: None,
                    subject: None,
                    text: None,
                    html: None,
                    attachments: 0,
                    extracted_urls: Vec::new(),
                    extracted_codes: Vec::new(),
                    timestamp_ms: data.started_at_ms,
                    is_error: failed,
                    error: failed.then(|| "the mailer failed to send the email".to_owned()),
                });
            }
            SpanCategory::Sms if field(&data.fields, "operation") == Some("sms.send") => {
                with(&data.trace, |trace| trace.mail_count += 1);
                self.store.upsert_mail(MailRecord {
                    id: self.store.next_id(),
                    message_id: field(&data.fields, "sms.message.id")
                        .map_or_else(|| uuid::Uuid::now_v7().to_string(), str::to_owned),
                    trace_id: data.trace_id.clone(),
                    kind: "sms".to_owned(),
                    mailer: field(&data.fields, "sms.sender").map(str::to_owned),
                    transport: field(&data.fields, "sms.driver").map(str::to_owned),
                    from: None,
                    to: None,
                    cc: None,
                    bcc: None,
                    subject: None,
                    text: None,
                    html: None,
                    attachments: 0,
                    extracted_urls: Vec::new(),
                    extracted_codes: Vec::new(),
                    timestamp_ms: data.started_at_ms,
                    is_error: failed,
                    error: failed.then(|| "the sender failed to send the message".to_owned()),
                });
            }
            SpanCategory::Workflow => {
                if let Some(run_id) = field(&data.fields, "workflow.run") {
                    self.store.record_workflow_activity(WorkflowActivityRecord {
                        run_id: run_id.to_owned(),
                        workflow: field(&data.fields, "workflow.name").unwrap_or("workflow").to_owned(),
                        status: if failed { "failed" } else { "advanced" }.to_owned(),
                        error: None,
                        updated_at_ms: now_ms(),
                    });
                }
            }
            _ => {}
        }

        let Some(trace) = data.trace.take() else {
            return;
        };
        let Ok(mut accumulator) = trace.lock() else {
            return;
        };

        let record = SpanRecord {
            id: data.number,
            parent_id: data.parent,
            name: display_name(&data),
            target: data.target.clone(),
            category: data.category,
            level: data.level.to_owned(),
            start_offset_ms: round_ms(
                data.started_at
                    .saturating_duration_since(accumulator.started_at)
                    .as_secs_f64()
                    * 1000.0,
            ),
            duration_ms,
            started_at_ms: data.started_at_ms,
            is_error: failed,
            error,
            fields: data.fields.clone(),
            location,
            vendor,
            bindings,
            read_back: false,
        };
        if !data.is_root {
            if accumulator.spans.len() < MAX_SPANS {
                accumulator.spans.push(record);
            } else {
                accumulator.dropped_spans += 1;
            }
            return;
        }

        // The root span closed, so its trace is whole...
        let duration_ms = accumulator.reported_duration_ms.map_or(duration_ms, round_ms);
        let mut spans = std::mem::take(&mut accumulator.spans);
        spans.push(SpanRecord {
            duration_ms,
            start_offset_ms: 0.0,
            ..record
        });
        sort_spans(&mut spans);

        let text = |name: &str| field(&data.fields, name).map(str::to_owned);
        let (method, path, route) = (text("method"), text("path"), text("route"));
        // A file from `public/`, or a package's asset, isn't the application's work, and a page
        // asks for several. One that something was logged about stays, for its log lines to link to...
        if accumulator.kind == TraceKind::Request
            && spans.len() == 1
            && route.is_none()
            && accumulator.log_count + accumulator.exception_count == 0
            && is_file_request(method.as_deref(), path.as_deref(), accumulator.status_code)
        {
            return;
        }
        let name = match accumulator.kind {
            TraceKind::Request => format!(
                "{} {}",
                method.as_deref().unwrap_or("HTTP"),
                path.as_deref().or(route.as_deref()).unwrap_or("/")
            ),
            TraceKind::Workflow => accumulator
                .workflow_name
                .clone()
                .unwrap_or_else(|| data.name.to_owned()),
            TraceKind::Job => accumulator.job_name.clone().unwrap_or_else(|| data.name.to_owned()),
            TraceKind::Command => text("command").unwrap_or_else(|| data.name.to_owned()),
            TraceKind::Schedule => text("task").unwrap_or_else(|| data.name.to_owned()),
            TraceKind::Tick => text("tick").unwrap_or_else(|| data.name.to_owned()),
            _ => text("operation").unwrap_or_else(|| data.name.to_owned()),
        };

        let record = TraceRecord {
            id: accumulator.trace_id.clone(),
            kind: accumulator.kind,
            name,
            process: String::new(),
            pid: 0,
            method,
            path,
            route,
            status_code: accumulator.status_code,
            duration_ms,
            // Sending most bodies takes no time worth telling apart from the handler's...
            responded_ms: accumulator
                .responded_ms
                .filter(|responded_ms| duration_ms - responded_ms >= STREAMED_FOR_MS),
            started_at_ms: accumulator.started_at_ms,
            finished_at_ms: now_ms(),
            is_error: accumulator.is_error || failed,
            error: accumulator.error.clone(),
            query_count: 0,
            total_query_ms: 0.0,
            duplicate_query_count: 0,
            slow_query_count: 0,
            cache_hits: accumulator.cache_hits,
            cache_misses: accumulator.cache_misses,
            http_client_count: accumulator.http_client_count,
            mail_count: accumulator.mail_count,
            log_count: accumulator.log_count,
            exception_count: accumulator.exception_count,
            workflow_run_id: accumulator.workflow_run_id.clone(),
            workflow_name: accumulator.workflow_name.clone(),
            job_id: accumulator.job_id.clone(),
            job_name: accumulator.job_name.clone(),
            queue: accumulator.queue.clone(),
            fields: data.fields,
            spans,
            dropped_spans: accumulator.dropped_spans,
        };
        drop(accumulator);

        self.store.record_trace(record);
    }
}

impl StudioLayer {
    fn record_query_from_span(&self, data: &SpanData, duration_ms: f64, failed: bool) {
        let Some(sql) = field(&data.fields, "db.query.text") else {
            return;
        };
        let (operation, table) = parse_sql_op_table(sql);

        self.store.record_query(QueryRecord {
            id: self.store.next_id(),
            trace_id: data.trace_id.clone(),
            sql: sql.to_owned(),
            normalized_sql: normalize_sql(sql),
            is_write: !matches!(operation.as_deref(), Some("SELECT" | "WITH")),
            operation,
            table,
            connection: "default".to_owned(),
            driver: field(&data.fields, "db.system.name").unwrap_or("sql").to_owned(),
            duration_ms,
            is_slow: false,
            joined_transaction: false,
            bindings: Vec::new(),
            location: None,
            vendor: None,
            read_back: false,
            started_at_ms: data.started_at_ms,
            is_error: failed,
            error: failed.then(|| "the query failed".to_owned()),
        });
    }
}

fn with(trace: &Option<Arc<Mutex<TraceAccumulator>>>, change: impl FnOnce(&mut TraceAccumulator)) {
    if let Some(trace) = trace
        && let Ok(mut accumulator) = trace.lock()
    {
        change(&mut accumulator);
    }
}

fn categorize(target: &str, name: &str) -> SpanCategory {
    match (target, name) {
        (REQUEST_TARGET, _) => SpanCategory::Request,
        (DB_TARGET, _) => SpanCategory::Db,
        (CACHE_TARGET, _) => SpanCategory::Cache,
        (REDIS_TARGET, _) => SpanCategory::Redis,
        (HTTP_CLIENT_TARGET, _) => SpanCategory::HttpClient,
        (QUEUE_TARGET, _) => SpanCategory::Job,
        (WORKFLOW_TARGET, "step") => SpanCategory::WorkflowStep,
        (WORKFLOW_TARGET, _) => SpanCategory::Workflow,
        (MAIL_TARGET, _) => SpanCategory::Mail,
        (SMS_TARGET, _) => SpanCategory::Sms,
        (COMMAND_TARGET, _) => SpanCategory::Command,
        (SCHEDULE_TARGET, _) => SpanCategory::Schedule,
        (TICK_TARGET, _) => SpanCategory::Tick,
        (_, "background") => SpanCategory::Background,
        _ => SpanCategory::Custom,
    }
}

/// The kind of trace a span starts when it has no captured span above it.
fn root_kind(target: &str, name: &str) -> Option<TraceKind> {
    match (target, name) {
        (REQUEST_TARGET, "request") => Some(TraceKind::Request),
        (QUEUE_TARGET, "job") => Some(TraceKind::Job),
        (WORKFLOW_TARGET, "workflow") => Some(TraceKind::Workflow),
        (COMMAND_TARGET, "command") => Some(TraceKind::Command),
        (SCHEDULE_TARGET, "scheduled_task") => Some(TraceKind::Schedule),
        (TICK_TARGET, "tick") => Some(TraceKind::Tick),
        (_, "background") => Some(TraceKind::Background),
        _ => None,
    }
}

fn display_name(data: &SpanData) -> String {
    let text = |name: &str| field(&data.fields, name);
    let operation = text("operation").unwrap_or(data.name);

    match data.category {
        SpanCategory::Request => format!(
            "{} {}",
            text("method").unwrap_or("HTTP"),
            text("route").or(text("path")).unwrap_or("/")
        ),
        SpanCategory::Cache => match text("cache.key") {
            Some(key) => format!("{operation} {key}"),
            None => operation.to_owned(),
        },
        SpanCategory::HttpClient => format!(
            "{} {}",
            text("method").unwrap_or("HTTP"),
            text("url").unwrap_or_default()
        ),
        SpanCategory::Workflow => format!("workflow {}", text("workflow.name").unwrap_or(data.name)),
        SpanCategory::WorkflowStep => format!("step {}", text("workflow.step").unwrap_or(data.name)),
        SpanCategory::Job => text("job").unwrap_or(data.name).to_owned(),
        SpanCategory::Command => text("command").unwrap_or(data.name).to_owned(),
        _ => operation.to_owned(),
    }
}

/// Whether a log line belongs in Studio's log. An application's own lines do from `debug` up.
/// Laravel's lines do from `info` up, and a dependency's only as warnings and errors, since their
/// lower levels describe their internals.
fn keeps_log(metadata: &Metadata<'_>, target: &str, bridged: bool) -> bool {
    let level = *metadata.level();
    if target == "laravel" || target.starts_with("laravel::") {
        return level <= Level::INFO;
    }
    let dependency = bridged
        || metadata.file().is_some_and(|file| {
            let file = file.replace('\\', "/");
            file.contains("/registry/src/") || file.contains("/git/checkouts/") || file.starts_with("/rustc/")
        });
    if dependency {
        return level <= Level::WARN;
    }

    level <= Level::DEBUG
}

/// The fields that repeat, in OpenTelemetry's names, what a span's own fields already say. A span's
/// `otel.name` is kept as `operation`, since it's the only name some spans have.
fn is_noise(name: &str) -> bool {
    name.starts_with("otel.")
        || matches!(
            name,
            "http.request.method"
                | "http.request.method_original"
                | "http.response.status_code"
                | "http.route"
                | "url.path"
                | "url.scheme"
                | "url.full"
                | "messaging.operation.name"
                | "messaging.operation.type"
                | "messaging.destination.name"
                | "messaging.message.id"
                | "messaging.system"
        )
}

const fn level_name(level: Level) -> &'static str {
    match level {
        Level::ERROR => "error",
        Level::WARN => "warn",
        Level::INFO => "info",
        Level::DEBUG => "debug",
        Level::TRACE => "trace",
    }
}

fn field<'a>(fields: &'a BTreeMap<String, Value>, name: &str) -> Option<&'a str> {
    fields.get(name).and_then(Value::as_str)
}

fn as_status(value: &Value) -> Option<u16> {
    value.as_u64().and_then(|status| u16::try_from(status).ok())
}

/// The error handler's text channels write an error's causes as a debug-formatted list.
fn parse_causes(text: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(text).unwrap_or_else(|_| {
        let text = text.trim().trim_start_matches('[').trim_end_matches(']').trim();
        if text.is_empty() {
            Vec::new()
        } else {
            vec![text.trim_matches('"').to_owned()]
        }
    })
}

/// Collects a span's or an event's fields as JSON values.
#[derive(Default)]
struct FieldMap(BTreeMap<String, Value>);

impl FieldMap {
    fn insert(&mut self, field: &Field, value: Value) {
        // A span's `otel.name` is the readable name of its operation, such as `SELECT users`...
        let name = match field.name() {
            "otel.name" => "operation",
            name => name,
        };
        self.0.insert(name.to_owned(), value);
    }
}

impl Visit for FieldMap {
    fn record_f64(&mut self, field: &Field, value: f64) {
        if let Some(number) = serde_json::Number::from_f64(value) {
            self.insert(field, Value::Number(number));
        }
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.insert(field, value.into());
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.insert(field, value.into());
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.insert(field, value.into());
    }

    fn record_str(&mut self, field: &Field, value: &str) {
        self.insert(field, value.into());
    }

    fn record_error(&mut self, field: &Field, value: &(dyn std::error::Error + 'static)) {
        self.insert(field, value.to_string().into());
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        let text = format!("{value:?}");
        // `%value` fields arrive through `Debug` of a `Display` wrapper, and print bare. A `?value`
        // string prints quoted, and reads better without its quotes...
        let text = match text.strip_prefix('"').and_then(|text| text.strip_suffix('"')) {
            Some(unquoted) if !unquoted.contains('"') => unquoted.to_owned(),
            _ => text,
        };
        self.insert(field, text.into());
    }
}

#[cfg(test)]
mod tests {
    use super::is_file_request;

    #[test]
    fn a_request_for_a_file_is_told_from_a_request_for_a_page() {
        assert!(is_file_request(Some("GET"), Some("/favicon.ico"), Some(200)));
        assert!(is_file_request(
            Some("GET"),
            Some("/build/assets/app-4f2a.js"),
            Some(304)
        ));
        assert!(is_file_request(Some("HEAD"), Some("/robots.txt"), Some(200)));

        // A missing file is worth seeing...
        assert!(!is_file_request(Some("GET"), Some("/favicon.ico"), Some(404)));
        // A page, a dotfile's directory, and a request whose client left before any response...
        assert!(!is_file_request(Some("GET"), Some("/posts/7"), Some(200)));
        assert!(!is_file_request(Some("GET"), Some("/.well-known"), Some(200)));
        assert!(!is_file_request(Some("GET"), Some("/report.pdf"), None));
        assert!(!is_file_request(Some("POST"), Some("/upload.php"), Some(200)));
    }
}
