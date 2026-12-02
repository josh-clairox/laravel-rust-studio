import { boot } from '../api';
import { ago, count, duration, shortType, useNow } from '../format';
import { Page } from '../Page';
import { Link, navigate } from '../router';
import type { Diagnostics, Issue, LatencyPoint, Overview } from '../types';
import { Badge, Card, CardHeader, Dot, Empty, Icon, Location, Prose, cx, type IconName, type Tone } from '../ui';
import { TraceTable } from './Traces';

export function OverviewPage({ overview }: { overview: Overview | undefined }) {
    if (!overview) {
        return <Page title="Overview">{null}</Page>;
    }

    const { diagnostics } = overview;
    const workflows = overview.workflow_counts;
    const active = (workflows.pending ?? 0) + (workflows.running ?? 0) + (workflows.waiting ?? 0);
    const health: Record<string, { tone: Tone; label: string }> = {
        healthy: { tone: 'ok', label: 'Healthy' },
        degraded: { tone: 'warn', label: 'Needs attention' },
        critical: { tone: 'bad', label: 'Failing' },
    };
    const state = health[diagnostics.status] ?? { tone: 'neutral' as Tone, label: diagnostics.status };
    // With problems that only an earlier run showed set apart, the status is of what this run has shown.
    const since = diagnostics.before_restart?.length ? 'since the server restarted' : null;

    return (
        <Page
            title={
                <span className="flex items-center gap-2">
                    {boot.appName}
                    <Badge tone={state.tone}>
                        <Dot tone={state.tone} />
                        {state.label}
                    </Badge>
                </span>
            }
            subtitle={
                diagnostics.issue_count > 0
                    ? `${diagnostics.critical_count} critical and ${diagnostics.warning_count} warnings ${since ?? 'in what Studio captured'}.`
                    : `Studio found nothing wrong ${since ?? 'in what it captured'}.`
            }
        >
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
                <Metric
                    to="/traces?kind=request"
                    icon="requests"
                    label="Requests"
                    value={count(overview.total_requests)}
                    note={overview.total_errors > 0 ? `${overview.error_rate_pct}% failed` : 'none failed'}
                    tone={overview.total_errors > 0 ? 'bad' : undefined}
                />
                <Metric
                    to="/traces?kind=request&slow=true"
                    icon="clock"
                    label="Response time"
                    value={duration(overview.avg_request_ms)}
                    note={`p95 ${duration(overview.p95_request_ms)}`}
                    tone={overview.p95_request_ms >= boot.slowRequestMs ? 'warn' : undefined}
                />
                <Metric
                    to={overview.duplicate_query_traces > 0 ? '/queries?show=repeated' : overview.slow_queries > 0 ? '/queries?show=slow' : '/queries'}
                    icon="database"
                    label="Queries"
                    value={count(overview.total_queries)}
                    note={
                        overview.duplicate_query_traces > 0
                            ? `N+1 in ${overview.duplicate_query_traces} traces`
                            : overview.slow_queries > 0
                              ? `${overview.slow_queries} slow`
                              : 'none slow'
                    }
                    tone={overview.duplicate_query_traces > 0 || overview.slow_queries > 0 ? 'warn' : undefined}
                />
                <Metric
                    to="/exceptions"
                    icon="alert"
                    label="Exceptions"
                    value={count(overview.total_exceptions)}
                    note={overview.total_exceptions > 0 ? 'errors and panics' : 'none'}
                    tone={overview.total_exceptions > 0 ? 'bad' : undefined}
                />
                <Metric
                    to={workflows.failed ? '/workflows?status=failed' : '/workflows'}
                    icon="workflow"
                    label="Workflows"
                    value={count(active)}
                    note={workflows.failed ? `${workflows.failed} failed` : `active, ${count(workflows.completed ?? 0)} completed`}
                    tone={workflows.failed ? 'bad' : undefined}
                />
                <Metric
                    to="/queues"
                    icon="queue"
                    label="Queued jobs"
                    value={count(overview.pending_jobs_count)}
                    note={overview.failed_jobs_count > 0 ? `${overview.failed_jobs_count} failed` : 'none failed'}
                    tone={overview.failed_jobs_count > 0 ? 'bad' : undefined}
                />
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
                <div className="space-y-4">
                    <Card>
                        <CardHeader title="Response times" hint={`The latest ${overview.latency_series.length} requests, oldest first`} />
                        <LatencyChart points={overview.latency_series} />
                    </Card>
                    <Card className="overflow-hidden">
                        <CardHeader title="Latest activity">
                            <Link to="/traces" className="text-xs text-accent hover:underline">
                                All traces →
                            </Link>
                        </CardHeader>
                        {overview.recent_traces.length > 0 ? (
                            <TraceTable traces={overview.recent_traces} />
                        ) : (
                            <Empty title="Nothing captured yet" icon="requests">
                                Send the application a request. Its queries, logs, errors, and mail show up here, along with whatever its
                                queue workers do afterwards.
                            </Empty>
                        )}
                    </Card>
                </div>

                <Problems diagnostics={diagnostics} tone={state.tone} />
            </div>
        </Page>
    );
}

/**
 * The problems the code that runs now has shown, and under them the ones last seen before the server
 * restarted. A change to the code restarts it, so those may be fixed, and nothing says so until their
 * requests are sent again.
 */
function Problems({ diagnostics, tone }: { diagnostics: Diagnostics; tone: Tone }) {
    const now = useNow();
    const earlier = diagnostics.before_restart ?? [];
    // How much finding nothing says depends on what has run since the restart.
    const since = diagnostics.traces_since_start ?? 0;
    const none =
        since > 0
            ? `None in the ${count(since)} ${since === 1 ? 'request or job' : 'requests and jobs'} captured since the server restarted.`
            : 'No request or job has been captured since the server restarted.';

    return (
        <Card className="self-start">
            <CardHeader
                title="Problems"
                hint={diagnostics.issue_count > 0 ? 'Each names the line behind it and a way to fix it' : undefined}
            >
                {diagnostics.issue_count > 0 && <Badge tone={tone}>{diagnostics.issue_count}</Badge>}
            </CardHeader>
            {diagnostics.issues.length > 0 ? (
                <div className="divide-y divide-line">
                    {diagnostics.issues.map((issue, index) => (
                        <IssueRow key={index} issue={issue} now={now} />
                    ))}
                </div>
            ) : earlier.length === 0 ? (
                <Empty title="No problems found" icon="check">
                    Studio watches for errors, N+1 and slow queries, slow requests, failed outgoing requests, failed and overdue workflow
                    runs, and failed jobs.
                </Empty>
            ) : (
                <div className="flex items-start gap-2 px-4 py-3 text-xs leading-5 text-muted">
                    {since > 0 ? (
                        <Icon name="check" size={13} className="mt-1 shrink-0 text-ok" />
                    ) : (
                        <Icon name="clock" size={13} className="mt-1 shrink-0 text-faint" />
                    )}
                    {none}
                </div>
            )}
            {earlier.length > 0 && (
                <>
                    <div className="border-y border-line bg-bg/60 px-4 py-2 text-xs text-faint">
                        Before the server restarted {ago(diagnostics.started_at_ms, now)}, and not seen since
                    </div>
                    <div className="divide-y divide-line">
                        {earlier.map((issue, index) => (
                            <IssueRow key={index} issue={issue} now={now} earlier />
                        ))}
                    </div>
                </>
            )}
        </Card>
    );
}

function Metric({
    to,
    icon,
    label,
    value,
    note,
    tone,
}: {
    to: string;
    icon: IconName;
    label: string;
    value: string;
    note: string;
    tone?: 'warn' | 'bad';
}) {
    return (
        <Link to={to} className="group rounded-xl border border-line bg-panel px-4 py-3 transition-colors hover:border-faint/60">
            <div className="flex items-center gap-1.5 text-xs text-muted">
                <Icon name={icon} size={13} className="text-faint" />
                {label}
            </div>
            <div className="mt-1 text-2xl leading-8 font-semibold tabular-nums">{value}</div>
            <div className={cx('text-xs', tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : 'text-faint')}>{note}</div>
        </Link>
    );
}

function LatencyChart({ points }: { points: LatencyPoint[] }) {
    const now = useNow(5000);
    if (points.length === 0) {
        return <Empty title="No requests yet" icon="clock" />;
    }

    const longest = Math.max(...points.map((point) => point.duration_ms), 1);
    // A square-root scale keeps one slow request from flattening the rest.
    const height = (ms: number) => Math.max(4, Math.sqrt(ms / longest) * 100);
    const slow = boot.slowRequestMs <= longest ? Math.sqrt(boot.slowRequestMs / longest) * 100 : null;

    return (
        <div className="px-4 pt-4 pb-3">
            <div className="relative flex h-28 items-end gap-[3px]">
                {slow !== null && (
                    <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-warn/40" style={{ bottom: `${slow}%` }}>
                        <span className="absolute -top-4 right-0 text-[10px] text-warn/80">slow, {boot.slowRequestMs}ms</span>
                    </div>
                )}
                {points.map((point, index) => (
                    <button
                        key={`${point.trace_id}-${index}`}
                        type="button"
                        title={`${point.label}${point.status_code ? ` → ${point.status_code}` : ''}\n${duration(point.duration_ms)}, ${ago(point.timestamp_ms, now)}`}
                        onClick={() => navigate(`/traces/${encodeURIComponent(point.trace_id)}`)}
                        className={cx(
                            'min-w-[3px] flex-1 cursor-pointer rounded-t-sm transition-opacity hover:opacity-70',
                            point.is_error
                                ? 'bg-bad'
                                : (point.status_code ?? 200) >= 400
                                  ? 'bg-warn'
                                  : point.duration_ms >= boot.slowRequestMs
                                    ? 'bg-warn/70'
                                    : 'bg-info/70',
                        )}
                        style={{ height: `${height(point.duration_ms)}%`, maxWidth: 18 }}
                    />
                ))}
            </div>
            <div className="mt-2 flex justify-between text-[10px] text-faint">
                <span>{ago(points[0]?.timestamp_ms, now)}</span>
                <span>longest {duration(longest)}</span>
                <span>{ago(points[points.length - 1]?.timestamp_ms, now)}</span>
            </div>
        </div>
    );
}

const CATEGORIES: Record<string, string> = {
    exception: 'Exception',
    n_plus_one: 'N+1 query',
    slow_query: 'Slow query',
    slow_request: 'Slow request',
    http_client_error: 'Outgoing request',
    workflow_failed: 'Workflow',
    workflow_overdue: 'Workflow',
    job_failed: 'Failed job',
    queue_paused: 'Queue',
    queue_unreachable: 'Queue',
};

function IssueRow({ issue, now, earlier }: { issue: Issue; now: number; earlier?: boolean }) {
    const tone: Tone = issue.severity === 'critical' ? 'bad' : issue.severity === 'warning' ? 'warn' : 'info';
    const target =
        issue.category === 'exception' && issue.resource_id
            ? `/exceptions?id=${issue.resource_id}`
            : issue.category.startsWith('workflow') && issue.resource_id
              ? `/workflows/${issue.resource_id}`
              : issue.category === 'job_failed' || issue.category.startsWith('queue_')
                ? '/queues'
                : issue.trace_id
                  ? `/traces/${encodeURIComponent(issue.trace_id)}`
                  : null;
    const title = issue.category === 'exception' ? issue.title.replace(/^[\w:]+(?= \(|:)/, shortType) : issue.title;

    return (
        <div
            onClick={target ? () => navigate(target) : undefined}
            className={cx('px-4 py-3', target && 'cursor-pointer hover:bg-hover')}
        >
            <div className={cx('flex items-start gap-2', earlier && 'opacity-60')}>
                <span className="mt-[7px]">
                    <Dot tone={tone} />
                </span>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                        <Badge tone={tone}>{CATEGORIES[issue.category] ?? issue.category}</Badge>
                        {issue.last_seen_ms !== undefined && (
                            <span className="ml-auto shrink-0 text-[11px] text-faint tabular-nums">{ago(issue.last_seen_ms, now)}</span>
                        )}
                    </div>
                    <div className="mt-1 text-[13px] leading-5 font-medium break-words">{title}</div>
                    {issue.detail !== issue.title && !issue.title.endsWith(issue.detail) && (
                        <div className="mono mt-1 line-clamp-3 text-xs leading-5 break-words text-muted">{issue.detail}</div>
                    )}
                    {issue.location && (
                        <div className="mt-1.5 text-xs">
                            <Location location={issue.location} />
                        </div>
                    )}
                    <div className="mt-1.5 flex gap-1.5 text-xs leading-5 text-faint">
                        <Icon name="bolt" size={12} className="mt-1" />
                        <span>
                            <Prose>{issue.hint}</Prose>
                        </span>
                    </div>
                </div>
            </div>
        </div>
    );
}
