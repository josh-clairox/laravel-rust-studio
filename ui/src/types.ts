// The shapes Studio's API answers with. They mirror `src/types.rs`.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type TraceKind = 'request' | 'job' | 'workflow' | 'command' | 'schedule' | 'tick' | 'background' | 'custom';

export type SpanCategory =
    | 'request'
    | 'db'
    | 'cache'
    | 'redis'
    | 'http_client'
    | 'job'
    | 'workflow'
    | 'workflow_step'
    | 'mail'
    | 'sms'
    | 'command'
    | 'schedule'
    | 'tick'
    | 'background'
    | 'custom';

export interface Binding {
    type_name: string;
    value: string | null;
}

export interface Span {
    id: number;
    parent_id: number | null;
    name: string;
    target: string;
    category: SpanCategory;
    level: string;
    start_offset_ms: number;
    duration_ms: number;
    started_at_ms: number;
    is_error: boolean;
    error: string | null;
    fields: Record<string, Json>;
    location?: string;
    vendor?: string;
    /** Whether the query read back the row that the write before it, from the same line, had just written. */
    read_back?: boolean;
    bindings?: Binding[];
}

export interface TraceSummary {
    id: string;
    kind: TraceKind;
    name: string;
    process: string;
    method?: string;
    path?: string;
    route?: string;
    status_code?: number;
    duration_ms: number;
    /** How long a request took to answer, when its response then went on streaming. */
    responded_ms?: number;
    started_at_ms: number;
    is_error: boolean;
    error?: string;
    span_count: number;
    query_count: number;
    total_query_ms: number;
    duplicate_query_count: number;
    slow_query_count: number;
    cache_hits: number;
    cache_misses: number;
    http_client_count: number;
    mail_count: number;
    exception_count: number;
    workflow_run_id?: string;
    workflow_name?: string;
    job_name?: string;
    queue?: string;
}

export interface Trace extends Omit<TraceSummary, 'span_count'> {
    pid: number;
    finished_at_ms: number;
    log_count: number;
    job_id?: string;
    fields: Record<string, Json>;
    spans: Span[];
    dropped_spans?: number;
}

export interface Query {
    id: number;
    trace_id?: string;
    sql: string;
    normalized_sql: string;
    operation?: string;
    table?: string;
    connection: string;
    driver: string;
    duration_ms: number;
    is_slow: boolean;
    is_write: boolean;
    joined_transaction: boolean;
    bindings?: Binding[];
    location?: string;
    vendor?: string;
    /** Whether the query read back the row that the write before it, from the same line, had just written. */
    read_back?: boolean;
    started_at_ms: number;
    is_error: boolean;
    error?: string;
}

export interface LogLine {
    id: number;
    trace_id?: string;
    span_id?: number;
    level: 'error' | 'warn' | 'info' | 'debug' | 'trace';
    target: string;
    message: string;
    fields: Record<string, Json>;
    timestamp_ms: number;
}

export interface Exception {
    id: number;
    trace_id?: string;
    error_type: string;
    message: string;
    location?: string;
    causes: string[];
    context: Record<string, Json>;
    method?: string;
    path?: string;
    route?: string;
    timestamp_ms: number;
}

export interface Mail {
    id: number;
    message_id: string;
    trace_id?: string;
    kind: 'mail' | 'sms';
    mailer?: string;
    transport?: string;
    from?: string;
    to?: string;
    cc?: string;
    bcc?: string;
    subject?: string;
    text?: string;
    html?: string;
    attachments: number;
    extracted_urls: string[];
    extracted_codes: string[];
    timestamp_ms: number;
    is_error: boolean;
    error?: string;
}

export interface HttpClientRequest {
    id: number;
    trace_id?: string;
    method: string;
    url: string;
    host?: string;
    status?: number;
    duration_ms: number;
    retries: number;
    is_error: boolean;
    error?: string;
    timestamp_ms: number;
}

export interface CacheOperation {
    id: number;
    trace_id?: string;
    operation: string;
    store: string;
    key?: string;
    hit?: boolean;
    duration_ms: number;
    is_error: boolean;
    timestamp_ms: number;
}

export interface TraceDetails {
    trace: Trace;
    queries: Query[];
    logs: LogLine[];
    exceptions: Exception[];
    mails: Mail[];
    http_client: HttpClientRequest[];
    cache: CacheOperation[];
}

export interface Issue {
    severity: 'critical' | 'warning' | 'info';
    category: string;
    title: string;
    detail: string;
    location?: string;
    trace_id?: string;
    resource_id?: string;
    hint: string;
    next?: string;
    /** When the problem last showed. A condition that holds now, such as a paused queue, has none. */
    last_seen_ms?: number;
}

export interface Diagnostics {
    /** As the problems in `issues` make it. */
    status: 'healthy' | 'degraded' | 'critical';
    generated_at_ms: number;
    issue_count: number;
    critical_count: number;
    warning_count: number;
    issues: Issue[];
    /**
     * The problems last seen before the server last started, which the status and the counts leave out.
     * A debug build serves the interface from disk, where it may be newer than the binary that answers it,
     * and a binary from before these fields sends none of the three.
     */
    before_restart?: Issue[];
    started_at_ms?: number;
    /** How many requests, queued jobs, and workflow advances were captured since the server started. */
    traces_since_start?: number;
}

export interface LatencyPoint {
    trace_id: string;
    timestamp_ms: number;
    duration_ms: number;
    status_code: number | null;
    label: string;
    is_error: boolean;
}

export interface Overview {
    uptime_seconds: number;
    total_requests: number;
    total_errors: number;
    error_rate_pct: number;
    avg_request_ms: number;
    p95_request_ms: number;
    total_queries: number;
    slow_queries: number;
    duplicate_query_traces: number;
    total_exceptions: number;
    total_mails: number;
    total_http_client: number;
    cache_hit_rate_pct: number | null;
    workflow_counts: Record<string, number>;
    failed_jobs_count: number;
    pending_jobs_count: number;
    recent_traces: TraceSummary[];
    recent_exceptions: Exception[];
    diagnostics: Diagnostics;
    latency_series: LatencyPoint[];
}

export interface SystemInfo {
    app_name: string;
    app_env: string;
    app_debug: boolean;
    studio_version: string;
    studio_path: string;
    mcp_enabled: boolean;
    database_feature: boolean;
    default_db_connection: string;
    default_queue_connection: string;
    default_cache_store: string;
    default_workflow_store: string;
    uptime_seconds: number;
    slow_query_ms: number;
    slow_request_ms: number;
    buffer_counts: Record<string, number>;
    process: string;
    pid: number;
    journal_dir: string | null;
}

export type RunStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';

export interface RunSummary {
    id: string;
    workflow: string;
    status: RunStatus;
    connection?: string;
    queue?: string;
    error?: string;
    wake_at?: string;
    created_at?: string;
    finished_at?: string;
    duration_ms: number | null;
    step_count: number;
    waiting_tokens: string[];
    attributes: Record<string, string>;
    purged: boolean;
}

export interface RunStep {
    kind: 'step' | 'sleep' | 'wait' | 'inbox' | string;
    name: string;
    status: 'pending' | 'completed' | 'failed';
    tries: number;
    output?: Json;
    error?: string;
    wake_at?: string;
    started_at: string;
    finished_at?: string;
    duration_ms: number | null;
    timed_out: boolean;
}

export interface RunDetail extends Omit<RunSummary, 'step_count' | 'waiting_tokens'> {
    input?: Json;
    output?: Json;
    context?: Json;
    steps: RunStep[];
    waits: { token: string; number: number | null; resumed_at: string | null; is_waiting: boolean }[];
    resumes: { token: string; number: number; value: Json; created_at: string }[];
    can_retry: boolean;
    can_cancel: boolean;
    source: string;
}

export interface RunList {
    source: string;
    store_driver: string;
    database_enabled: boolean;
    table_ready: boolean;
    note?: string;
    counts: Record<string, number>;
    runs: RunSummary[];
}

export interface QueueDepth {
    connection: string;
    driver: string;
    queue: string;
    pending: number;
    reserved: number;
    delayed: number;
    oldest_pending: string | null;
    approximate: boolean;
    paused: boolean;
    /** Why the queue's depth couldn't be read, such as a Redis server that's down. */
    error?: string;
}

export interface PendingJob {
    id: number;
    connection: string;
    queue: string;
    job_id: string | null;
    job_name: string;
    display_name: string | null;
    state: 'pending' | 'reserved' | 'delayed';
    attempts: number;
    available_at: string;
    reserved_at: string | null;
    created_at: string;
    batch_id: string | null;
    data: Json;
}

export interface FailedJob {
    id: number;
    job_id: string;
    connection: string;
    queue: string;
    job_name: string;
    display_name: string | null;
    error: string;
    failed_at: string;
    batch_id: string | null;
    data: Json;
}

export interface Batch {
    id: string;
    name: string | null;
    total_jobs: number;
    pending_jobs: number;
    failed_jobs: number;
    processed_jobs: number;
    progress_pct: number;
    status: string;
    created_at: string;
    cancelled_at: string | null;
    finished_at: string | null;
}

export interface JobActivity {
    id: number;
    job_id: string;
    name: string;
    connection: string;
    queue: string;
    attempt: number;
    outcome: string;
    duration_ms: number;
    error?: string;
    timestamp_ms: number;
}

export interface Queues {
    default_connection: string;
    all_paused: boolean;
    database_enabled: boolean;
    queues: QueueDepth[];
    pending_jobs: PendingJob[];
    failed_jobs: FailedJob[];
    batches: Batch[];
    recent_activity: JobActivity[];
    note?: string;
}

export interface ActionResult {
    ok: boolean;
    message: string;
    detail?: Json;
}

/** One record on the live stream. */
export type StudioEvent =
    | { type: 'trace'; data: TraceSummary }
    | { type: 'query'; data: Query }
    | { type: 'exception'; data: Exception }
    | { type: 'log'; data: LogLine }
    | { type: 'mail'; data: Mail }
    | { type: 'workflow'; data: { run_id: string; workflow: string; status: string } }
    | { type: 'job'; data: JobActivity }
    | { type: 'cleared' };

export type Topic = StudioEvent['type'];

export interface Boot {
    basePath: string;
    appName: string;
    appEnv: string;
    hasDatabase: boolean;
    mcpEnabled: boolean;
    slowQueryMs: number;
    slowRequestMs: number;
    version: string;
}
