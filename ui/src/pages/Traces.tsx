import { useMemo, useState } from 'react';

import { boot, query, useApi } from '../api';
import { ago, clock, count, duration, useNow } from '../format';
import { Page } from '../Page';
import { Link, navigate, useSearchParam } from '../router';
import type { Span, SpanCategory, Trace, TraceDetails, TraceKind, TraceSummary } from '../types';
import {
    Badge,
    Card,
    Copy,
    Duration,
    Empty,
    ErrorNote,
    Field,
    Icon,
    JsonView,
    Location,
    SearchInput,
    Segmented,
    Sql,
    Tabs,
    Toggle,
    cx,
    statusTone,
    useFresh,
    type Tone,
} from '../ui';
import { ExceptionCard } from './Exceptions';
import { LogList } from './Logs';
import { QueryList } from './Queries';

const KINDS: { value: '' | TraceKind; label: string }[] = [
    { value: '', label: 'All' },
    { value: 'request', label: 'Requests' },
    { value: 'job', label: 'Jobs' },
    { value: 'workflow', label: 'Workflows' },
    { value: 'command', label: 'Commands' },
    { value: 'schedule', label: 'Scheduled' },
];

const KIND_TONES: Record<TraceKind, Tone> = {
    request: 'neutral',
    job: 'teal',
    workflow: 'pink',
    command: 'violet',
    schedule: 'info',
    tick: 'info',
    background: 'neutral',
    custom: 'neutral',
};

export function Traces() {
    const [kind, setKind] = useSearchParam('kind');
    const [status, setStatus] = useSearchParam('status');
    const [search, setSearch] = useSearchParam('search');
    const [slow, setSlow] = useSearchParam('slow');
    const traces = useApi<{ traces: TraceSummary[] }>(
        `/traces${query({ kind, status, search, slow: slow === 'true', limit: 200 })}`,
        { topics: ['trace'] },
    );

    return (
        <Page
            title="Traces"
            subtitle="Every request, job, workflow advance, command, and scheduled task, with what happened inside it"
            actions={
                <>
                    <Segmented value={kind as '' | TraceKind} onChange={setKind} options={KINDS} />
                    <Segmented
                        value={status}
                        onChange={setStatus}
                        options={[
                            { value: '', label: 'Any status' },
                            { value: '2xx', label: '2xx' },
                            { value: '4xx', label: '4xx' },
                            { value: '5xx', label: '5xx' },
                        ]}
                    />
                    <Toggle checked={slow === 'true'} onChange={(checked) => setSlow(checked ? 'true' : '')}>
                        <Icon name="clock" size={13} />
                        Slow
                    </Toggle>
                    <SearchInput value={search} onChange={setSearch} placeholder="Path, name, or ID" />
                </>
            }
        >
            <Card>
                {traces.error && <ErrorNote message={traces.error} />}
                {traces.data && traces.data.traces.length === 0 && (
                    <Empty title="No traces yet" icon="requests">
                        Send the application a request, and it shows up here with its queries, logs, and timing. Studio's own requests are
                        left out.
                    </Empty>
                )}
                {traces.data && traces.data.traces.length > 0 && <TraceTable traces={traces.data.traces} />}
            </Card>
        </Page>
    );
}

export function TraceTable({ traces }: { traces: TraceSummary[] }) {
    const now = useNow();
    const fresh = useFresh(traces.map((trace) => trace.id));
    const longest = Math.max(...traces.map((trace) => trace.duration_ms), 1);

    // The table also sits in the overview's narrower column, so its optional columns go by its own width.
    return (
        <div className="@container divide-y divide-line">
            {traces.map((trace) => (
                <div
                    key={trace.id}
                    onClick={() => navigate(`/traces/${encodeURIComponent(trace.id)}`)}
                    className={cx('flex h-10 cursor-pointer items-center gap-3 px-4 hover:bg-hover', fresh(trace.id))}
                >
                    <div className="w-12 shrink-0">
                        <TraceStatus trace={trace} />
                    </div>
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                        {trace.kind !== 'request' && <Badge tone={KIND_TONES[trace.kind]}>{trace.kind}</Badge>}
                        <span className="mono truncate text-[12.5px]">
                            {trace.kind === 'request' && <span className="mr-1.5 font-semibold text-muted">{trace.method}</span>}
                            {trace.kind === 'request' ? (trace.path ?? trace.name) : trace.name}
                        </span>
                        {trace.duplicate_query_count > 0 && (
                            <Badge tone="warn" title={`${trace.duplicate_query_count} repeated queries`}>
                                N+1
                            </Badge>
                        )}
                        {trace.slow_query_count > 0 && <Badge tone="warn">slow query</Badge>}
                        {trace.responded_ms !== undefined && (
                            <Badge title={`Answered in ${duration(trace.responded_ms)}, then went on streaming`}>stream</Badge>
                        )}
                        {trace.exception_count > 0 && <Badge tone="bad">exception</Badge>}
                        {trace.mail_count > 0 && (
                            <Badge tone="ok">
                                <Icon name="mail" size={10} />
                                {trace.mail_count}
                            </Badge>
                        )}
                    </div>
                    <div className="hidden w-24 shrink-0 text-right text-xs text-faint tabular-nums @3xl:block">
                        {trace.query_count > 0 && `${count(trace.query_count)} ${trace.query_count === 1 ? 'query' : 'queries'}`}
                    </div>
                    <div className="hidden w-28 shrink-0 @2xl:block">
                        <div className="h-1 overflow-hidden rounded-full bg-raised">
                            <div
                                className={cx(
                                    'h-full rounded-full',
                                    trace.is_error ? 'bg-bad' : answeredIn(trace) >= boot.slowRequestMs ? 'bg-warn' : 'bg-info/70',
                                )}
                                style={{ width: `${Math.max(3, Math.sqrt(trace.duration_ms / longest) * 100)}%` }}
                            />
                        </div>
                    </div>
                    <div className="w-16 shrink-0 text-right">
                        <Duration
                            ms={trace.duration_ms}
                            slow={trace.kind === 'request' && trace.responded_ms === undefined ? boot.slowRequestMs : undefined}
                        />
                    </div>
                    <div className="hidden w-20 shrink-0 truncate text-right text-[11px] text-faint @4xl:block">{trace.process}</div>
                    <div className="w-16 shrink-0 text-right text-[11px] text-faint tabular-nums">{ago(trace.started_at_ms, now)}</div>
                </div>
            ))}
        </div>
    );
}

function TraceStatus({ trace }: { trace: Pick<TraceSummary, 'status_code' | 'is_error' | 'kind'> }) {
    if (trace.status_code) {
        return <Badge tone={statusTone(trace.status_code)}>{trace.status_code}</Badge>;
    }

    return <Badge tone={trace.is_error ? 'bad' : 'ok'}>{trace.is_error ? 'failed' : 'ok'}</Badge>;
}

// ---- One trace ----

type Tab = 'timeline' | 'queries' | 'logs' | 'exceptions' | 'mail' | 'cache' | 'http';

export function TraceDetail({ id }: { id: string }) {
    const details = useApi<TraceDetails>(`/traces/${encodeURIComponent(id)}`);
    const [tab, setTab] = useState<Tab>('timeline');

    if (details.error) {
        return (
            <Page title="Trace" back={{ to: '/traces', label: 'Traces' }}>
                <Card>
                    <Empty title="This trace is gone" icon="requests">
                        Studio keeps the latest {count(500)} traces, and this one isn't among them: {details.error}
                    </Empty>
                </Card>
            </Page>
        );
    }
    if (!details.data) {
        return (
            <Page title="Trace" back={{ to: '/traces', label: 'Traces' }}>
                {null}
            </Page>
        );
    }

    const { trace, queries, logs, exceptions, mails, cache, http_client: requests } = details.data;

    return (
        <Page
            back={{ to: '/traces', label: 'Traces' }}
            title={
                <span className="flex items-center gap-2">
                    <TraceStatus trace={trace} />
                    <span className="mono truncate text-sm">{trace.name}</span>
                </span>
            }
            subtitle={
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                        {trace.responded_ms === undefined
                            ? duration(trace.duration_ms)
                            : `answered in ${duration(trace.responded_ms)}, streamed for ${duration(trace.duration_ms - trace.responded_ms)}`}
                    </span>
                    <span>{clock(trace.started_at_ms)}</span>
                    <span>
                        {trace.process} · pid {trace.pid}
                    </span>
                    {trace.route && trace.route !== trace.path && <span className="mono">route {trace.route}</span>}
                    {trace.queue && <span>queue {trace.queue}</span>}
                    {trace.workflow_run_id && (
                        <Link to={`/workflows/${trace.workflow_run_id}`} className="text-accent hover:underline">
                            workflow run →
                        </Link>
                    )}
                    <span className="mono flex items-center text-faint">
                        {trace.id}
                        <Copy text={trace.id} />
                    </span>
                </span>
            }
        >
            <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
                <Stat label={trace.responded_ms === undefined ? 'Duration' : 'Answered in'} value={duration(answeredIn(trace))} />
                <Stat
                    label="Queries"
                    value={count(trace.query_count)}
                    note={trace.query_count > 0 ? duration(trace.total_query_ms) : undefined}
                    tone={trace.duplicate_query_count > 0 || trace.slow_query_count > 0 ? 'warn' : undefined}
                    flag={
                        trace.duplicate_query_count > 0
                            ? `${trace.duplicate_query_count} repeated`
                            : trace.slow_query_count > 0
                              ? `${trace.slow_query_count} slow`
                              : undefined
                    }
                />
                <Stat label="Cache" value={`${trace.cache_hits} / ${trace.cache_hits + trace.cache_misses}`} note="hits" />
                <Stat label="Outgoing requests" value={count(trace.http_client_count)} />
                <Stat label="Mail" value={count(trace.mail_count)} />
                <Stat label="Errors" value={count(trace.exception_count)} tone={trace.exception_count > 0 ? 'bad' : undefined} />
            </div>

            <Card>
                <Tabs
                    value={tab}
                    onChange={setTab}
                    tabs={[
                        { value: 'timeline', label: 'Timeline', count: trace.spans.length },
                        { value: 'queries', label: 'Queries', count: queries.length },
                        { value: 'logs', label: 'Logs', count: logs.length },
                        { value: 'exceptions', label: 'Exceptions', count: exceptions.length, tone: 'bad' },
                        { value: 'mail', label: 'Mail', count: mails.length },
                        { value: 'cache', label: 'Cache', count: cache.length },
                        { value: 'http', label: 'Outgoing', count: requests.length },
                    ]}
                />
                {tab === 'timeline' && <Waterfall trace={trace} />}
                {tab === 'queries' &&
                    (queries.length ? <QueryList queries={[...queries].reverse()} /> : <Empty title="This trace ran no queries" icon="database" />)}
                {tab === 'logs' && (logs.length ? <LogList logs={[...logs].reverse()} /> : <Empty title="Nothing was logged" icon="logs" />)}
                {tab === 'exceptions' &&
                    (exceptions.length ? (
                        <div className="space-y-3 p-4">
                            {exceptions.map((exception) => (
                                <ExceptionCard key={exception.id} exception={exception} />
                            ))}
                        </div>
                    ) : (
                        <Empty title="No errors" icon="check" />
                    ))}
                {tab === 'mail' &&
                    (mails.length ? (
                        <div className="divide-y divide-line">
                            {mails.map((mail) => (
                                <Link key={mail.id} to={`/mail?id=${mail.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-hover">
                                    <Badge tone="ok">{mail.kind}</Badge>
                                    <span className="font-medium">{mail.subject ?? mail.text ?? '(no subject)'}</span>
                                    <span className="text-muted">to {mail.to ?? '?'}</span>
                                </Link>
                            ))}
                        </div>
                    ) : (
                        <Empty title="No mail was sent" icon="mail" />
                    ))}
                {tab === 'cache' &&
                    (cache.length ? (
                        <div className="divide-y divide-line">
                            {[...cache].reverse().map((operation) => (
                                <div key={operation.id} className="flex items-center gap-3 px-4 py-2">
                                    <Badge tone={operation.hit === true ? 'ok' : operation.hit === false ? 'warn' : 'neutral'}>
                                        {operation.hit === true ? 'hit' : operation.hit === false ? 'miss' : operation.operation.replace('cache.', '')}
                                    </Badge>
                                    <span className="mono flex-1 truncate">{operation.key ?? operation.operation}</span>
                                    <span className="text-xs text-faint">{operation.store}</span>
                                    <Duration ms={operation.duration_ms} />
                                </div>
                            ))}
                        </div>
                    ) : (
                        <Empty title="The cache wasn't touched" />
                    ))}
                {tab === 'http' &&
                    (requests.length ? (
                        <div className="divide-y divide-line">
                            {[...requests].reverse().map((request) => (
                                <div key={request.id} className="flex items-center gap-3 px-4 py-2">
                                    <Badge tone={statusTone(request.status, request.is_error)}>{request.status ?? 'failed'}</Badge>
                                    <span className="mono flex-1 truncate">
                                        <span className="mr-1.5 font-semibold text-muted">{request.method}</span>
                                        {request.url}
                                    </span>
                                    {request.retries > 0 && <Badge tone="warn">retry {request.retries}</Badge>}
                                    <Duration ms={request.duration_ms} />
                                </div>
                            ))}
                        </div>
                    ) : (
                        <Empty title="No outgoing requests" />
                    ))}
            </Card>
        </Page>
    );
}

function Stat({ label, value, note, tone, flag }: { label: string; value: string; note?: string; tone?: 'warn' | 'bad'; flag?: string }) {
    return (
        <div className="rounded-xl border border-line bg-panel px-3.5 py-2.5">
            <div className="text-[11px] text-faint">{label}</div>
            <div className="flex items-baseline gap-1.5">
                <span className={cx('text-lg leading-7 font-semibold tabular-nums', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn')}>
                    {value}
                </span>
                {note && <span className="text-[11px] text-faint">{note}</span>}
            </div>
            {flag && <div className="text-[11px] text-warn">{flag}</div>}
        </div>
    );
}

// ---- The waterfall ----

const CATEGORY: Record<SpanCategory, { bar: string; label: string }> = {
    request: { bar: 'bg-fg/50', label: 'request' },
    db: { bar: 'bg-info', label: 'query' },
    cache: { bar: 'bg-warn', label: 'cache' },
    redis: { bar: 'bg-bad/70', label: 'redis' },
    http_client: { bar: 'bg-violet', label: 'http' },
    job: { bar: 'bg-teal', label: 'job' },
    workflow: { bar: 'bg-pink', label: 'workflow' },
    workflow_step: { bar: 'bg-pink/70', label: 'step' },
    mail: { bar: 'bg-ok', label: 'mail' },
    sms: { bar: 'bg-ok', label: 'sms' },
    command: { bar: 'bg-violet', label: 'command' },
    schedule: { bar: 'bg-info', label: 'task' },
    tick: { bar: 'bg-info', label: 'tick' },
    background: { bar: 'bg-fg/40', label: 'background' },
    custom: { bar: 'bg-fg/40', label: 'span' },
};

function normalize(sql: string): string {
    return sql
        .replace(/'(?:''|[^'])*'/g, '?')
        .replace(/\$\d+/g, '?')
        .replace(/\b\d+(?:\.\d+)?\b/g, '?')
        .replace(/\bin\s*\(\s*\?(?:\s*,\s*\?)*\s*\)/gi, 'in (?)')
        .replace(/\s+/g, ' ')
        .trim();
}

/** How long the application took to answer. A response that streams for minutes isn't slow for it. */
function answeredIn(trace: { duration_ms: number; responded_ms?: number }): number {
    return trace.responded_ms ?? trace.duration_ms;
}

function Waterfall({ trace }: { trace: Trace }) {
    const [selected, setSelected] = useState<number | null>(null);
    const [hideVendor, setHideVendor] = useState(false);

    const { rows, repeated, vendorCount } = useMemo(() => {
        const parents = new Map(trace.spans.map((span) => [span.id, span.parent_id]));
        const depth = (span: Span) => {
            let level = 0;
            for (let parent = span.parent_id; parent !== null && level < 32; parent = parents.get(parent) ?? null) {
                level += 1;
            }
            return level;
        };

        // Children follow their parent, in the order they started.
        const children = new Map<number | null, Span[]>();
        for (const span of trace.spans) {
            const siblings = children.get(span.parent_id) ?? [];
            siblings.push(span);
            children.set(span.parent_id, siblings);
        }
        const ordered: Span[] = [];
        const visit = (parent: number | null) => {
            for (const span of children.get(parent) ?? []) {
                ordered.push(span);
                visit(span.id);
            }
        };
        visit(null);

        const statements = new Map<string, number>();
        const key = (span: Span) => {
            const sql = span.fields['db.query.text'];
            // A read of the row its own line just wrote repeats with the write, and isn't an N+1 query.
            const counts = typeof sql === 'string' && !span.vendor && !span.read_back && /^\s*(select|with)\b/i.test(sql);

            return counts ? `${span.parent_id}|${normalize(sql)}` : null;
        };
        for (const span of ordered) {
            const statement = key(span);
            if (statement) {
                statements.set(statement, (statements.get(statement) ?? 0) + 1);
            }
        }

        return {
            rows: ordered.map((span) => ({ span, depth: depth(span) })),
            repeated: new Map(ordered.map((span) => [span.id, statements.get(key(span) ?? '') ?? 0])),
            vendorCount: ordered.filter((span) => span.vendor).length,
        };
    }, [trace]);

    const total = Math.max(trace.duration_ms, ...trace.spans.map((span) => span.start_offset_ms + span.duration_ms), 0.01);
    const visible = hideVendor ? rows.filter(({ span }) => !span.vendor) : rows;

    return (
        <div>
            <div className="flex items-center gap-3 border-b border-line px-4 py-2 text-[11px] text-faint">
                <div className="w-[38%] shrink-0">
                    {vendorCount > 0 && (
                        <Toggle checked={hideVendor} onChange={setHideVendor}>
                            Hide the framework's {vendorCount} queries
                        </Toggle>
                    )}
                </div>
                <div className="relative h-4 flex-1">
                    {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
                        <span
                            key={tick}
                            className="absolute top-0 tabular-nums"
                            style={tick === 1 ? { right: 0 } : { left: `${tick * 100}%` }}
                        >
                            {duration(total * tick)}
                        </span>
                    ))}
                </div>
                <div className="w-16 shrink-0" />
            </div>

            {trace.dropped_spans ? (
                <div className="border-b border-line bg-warn/10 px-4 py-2 text-xs text-warn">
                    This trace had {count(trace.dropped_spans)} more spans than Studio keeps of one trace. The first {count(trace.spans.length)} are shown.
                </div>
            ) : null}
            <div className="py-1">
                {visible.map(({ span, depth }) => {
                    const category = CATEGORY[span.category];
                    const times = repeated.get(span.id) ?? 0;

                    return (
                        <div key={span.id}>
                        <div
                            onClick={() => setSelected(selected === span.id ? null : span.id)}
                            className={cx(
                                'flex h-7 cursor-pointer items-center gap-3 px-4 text-xs',
                                selected === span.id ? 'bg-accent/10' : 'hover:bg-hover',
                                span.vendor && selected !== span.id && 'opacity-55',
                            )}
                        >
                            <div className="flex w-[38%] shrink-0 items-center gap-2" style={{ paddingLeft: depth * 14 }}>
                                <span className={cx('size-2 shrink-0 rounded-sm', span.is_error ? 'bg-bad' : category.bar)} />
                                <span className={cx('mono truncate', span.is_error && 'text-bad')}>{span.name}</span>
                                {times > 2 && <Badge tone="warn">N+1</Badge>}
                                {span.fields['cache.hit'] === true && <Badge tone="ok">hit</Badge>}
                                {span.fields['cache.hit'] === false && <Badge tone="warn">miss</Badge>}
                            </div>
                            <div className="relative h-full flex-1">
                                <div className="absolute inset-y-0 left-1/4 w-px bg-line/60" />
                                <div className="absolute inset-y-0 left-1/2 w-px bg-line/60" />
                                <div className="absolute inset-y-0 left-3/4 w-px bg-line/60" />
                                <div
                                    className={cx('absolute top-2 h-3 rounded-sm', span.is_error ? 'bg-bad' : category.bar)}
                                    style={{
                                        left: `${(span.start_offset_ms / total) * 100}%`,
                                        width: `max(2px, ${(span.duration_ms / total) * 100}%)`,
                                    }}
                                />
                            </div>
                            <div className="w-16 shrink-0 text-right">
                                <Duration ms={span.duration_ms} slow={span.category === 'db' ? boot.slowQueryMs : undefined} />
                            </div>
                        </div>
                        {selected === span.id && <SpanDetails span={span} repeated={times} />}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function SpanDetails({ span, repeated }: { span: Span; repeated: number }) {
    const sql = span.fields['db.query.text'];
    const hidden = new Set(['db.query.text', 'operation', 'id']);
    const fields = Object.entries(span.fields).filter(([name]) => !hidden.has(name));

    return (
        <div className="border-y border-line bg-bg/60 p-4">
            <div className="mb-2 flex items-center gap-2">
                <Badge>{CATEGORY[span.category].label}</Badge>
                <span className="mono text-[13px] font-medium">{span.name}</span>
                <span className="text-xs text-faint">
                    started at +{duration(span.start_offset_ms)}, took {duration(span.duration_ms)}
                </span>
            </div>
            {repeated > 2 && (
                <div className="mb-3 rounded-lg border border-warn/25 bg-warn/10 px-3 py-2 text-xs text-warn">
                    This statement ran {repeated} times in a row from the same place. Load the rows in one query instead: eager load the
                    relationship with <code>.with(…)</code>, count with <code>with_count</code>, or filter with <code>is_in(…)</code>.
                </div>
            )}
            {span.error && <div className="mb-3 rounded-lg border border-bad/25 bg-bad/10 px-3 py-2 text-xs text-bad">{span.error}</div>}
            {typeof sql === 'string' && (
                <div className="mb-3 rounded-lg border border-line bg-bg px-3 py-2.5">
                    <Sql sql={sql} />
                </div>
            )}
            {span.location && (
                <Field label={span.vendor ? `Built in ${span.vendor}` : 'Built at'}>
                    <Location location={span.location} vendor={span.vendor} />
                </Field>
            )}
            {span.bindings && span.bindings.length > 0 && (
                <Field label="Bindings">
                    <div className="flex flex-wrap gap-1.5">
                        {span.bindings.map((binding, index) => (
                            <Badge key={index} title="A bound value is hidden unless the query binds it with bind_visible">
                                <span className="text-faint">?{index + 1}</span>
                                {binding.value ?? binding.type_name}
                            </Badge>
                        ))}
                    </div>
                </Field>
            )}
            {fields.map(([name, value]) => (
                <Field key={name} label={name}>
                    <JsonView value={value} />
                </Field>
            ))}
        </div>
    );
}
