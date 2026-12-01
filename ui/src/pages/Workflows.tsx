import { useState } from 'react';

import { query, send, useApi } from '../api';
import { ago, dateTime, duration, useNow } from '../format';
import { Page } from '../Page';
import { Link, navigate, useSearchParam } from '../router';
import type { RunDetail, RunList, RunStatus, RunStep, TraceSummary } from '../types';
import {
    Badge,
    Button,
    Card,
    CardHeader,
    ConfirmButton,
    Copy,
    Dot,
    Empty,
    ErrorNote,
    Field,
    Icon,
    JsonView,
    Prose,
    SearchInput,
    Segmented,
    cx,
    useAction,
    type IconName,
    type Tone,
} from '../ui';

const STATUS: Record<RunStatus, { tone: Tone; label: string }> = {
    pending: { tone: 'neutral', label: 'pending' },
    running: { tone: 'accent', label: 'running' },
    waiting: { tone: 'info', label: 'waiting' },
    completed: { tone: 'ok', label: 'completed' },
    failed: { tone: 'bad', label: 'failed' },
    cancelled: { tone: 'neutral', label: 'cancelled' },
};

function RunStatusBadge({ status }: { status: RunStatus }) {
    const { tone, label } = STATUS[status] ?? { tone: 'neutral' as Tone, label: status };

    return (
        <Badge tone={tone}>
            <Dot tone={tone} pulse={status === 'running'} />
            {label}
        </Badge>
    );
}

export function Workflows() {
    const [status, setStatus] = useSearchParam('status');
    const [search, setSearch] = useSearchParam('search');
    const runs = useApi<RunList>(`/workflows${query({ status, search, limit: 100 })}`, { topics: ['workflow'], poll: 4000 });
    const [run, busy] = useAction(runs.reload);
    const now = useNow();
    const counts = runs.data?.counts ?? {};
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0);

    return (
        <Page
            title="Workflows"
            subtitle="Durable workflow runs: where each one is, what it waits for, and what its steps returned"
            actions={
                <>
                    <Segmented
                        value={status}
                        onChange={setStatus}
                        options={[
                            { value: '', label: 'All', count: total },
                            { value: 'waiting', label: 'Waiting', count: counts.waiting },
                            { value: 'pending', label: 'Pending', count: counts.pending },
                            { value: 'running', label: 'Running', count: counts.running },
                            { value: 'failed', label: 'Failed', count: counts.failed },
                            { value: 'completed', label: 'Completed', count: counts.completed },
                            { value: 'cancelled', label: 'Cancelled', count: counts.cancelled },
                        ]}
                    />
                    <SearchInput value={search} onChange={setSearch} placeholder="Workflow, run ID, or error" />
                    <Button
                        icon="refresh"
                        busy={busy}
                        title="Queue the wake-ups of runs that are overdue, as `workflow:recover` does"
                        onClick={() => run(() => send('POST', '/workflows/recover'))}
                    >
                        Recover
                    </Button>
                </>
            }
        >
            {runs.data?.note && (
                <div className="mb-4 rounded-lg border border-warn/25 bg-warn/10 px-3 py-2 text-xs text-warn">
                    <Prose>{runs.data.note}</Prose>
                </div>
            )}
            <Card className="overflow-hidden">
                {runs.error && <ErrorNote message={runs.error} />}
                {runs.data && runs.data.runs.length === 0 && (
                    <Empty title={status || search ? 'No runs match' : 'No workflow runs yet'} icon="workflow">
                        A run shows here as soon as a workflow is started, with each step it records. Runs advance on queue workers, so
                        keep <code>laravel queue:work</code> running.
                    </Empty>
                )}
                {runs.data && runs.data.runs.length > 0 && (
                    <div className="divide-y divide-line">
                        {runs.data.runs.map((item) => (
                            <div
                                key={item.id}
                                onClick={() => navigate(`/workflows/${item.id}`)}
                                className="flex min-h-12 cursor-pointer items-center gap-3 px-4 py-2 hover:bg-hover"
                            >
                                <div className="w-24 shrink-0">
                                    <RunStatusBadge status={item.status} />
                                </div>
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                        <span className="mono truncate text-[13px] font-medium">{item.workflow}</span>
                                        {Object.entries(item.attributes).map(([name, value]) => (
                                            <Badge key={name}>
                                                <span className="text-faint">{name}</span>
                                                {value}
                                            </Badge>
                                        ))}
                                    </div>
                                    <div className="truncate text-xs text-muted">
                                        {item.error ? (
                                            <span className="text-bad">{item.error}</span>
                                        ) : item.waiting_tokens.length > 0 ? (
                                            <>
                                                waits for <span className="mono text-info">{item.waiting_tokens.join(', ')}</span>
                                            </>
                                        ) : item.wake_at && (item.status === 'waiting' || item.status === 'pending') ? (
                                            <>wakes {ago(item.wake_at, now)}</>
                                        ) : (
                                            <span className="mono text-faint">{item.id}</span>
                                        )}
                                    </div>
                                </div>
                                <div className="w-16 shrink-0 text-right text-xs text-faint tabular-nums">
                                    {item.step_count} {item.step_count === 1 ? 'step' : 'steps'}
                                </div>
                                <div className="mono w-20 shrink-0 text-right text-xs text-muted tabular-nums">
                                    {item.duration_ms !== null ? duration(item.duration_ms) : ''}
                                </div>
                                <div className="w-16 shrink-0 text-right text-[11px] text-faint tabular-nums">{ago(item.created_at, now)}</div>
                            </div>
                        ))}
                    </div>
                )}
            </Card>
        </Page>
    );
}

// ---- One run ----

const STEP_ICONS: Record<string, IconName> = { step: 'bolt', sleep: 'clock', wait: 'pause', inbox: 'mail' };

export function WorkflowDetail({ id }: { id: string }) {
    const detail = useApi<RunDetail>(`/workflows/${id}`, { topics: ['workflow'], poll: 2500 });
    const traces = useApi<{ traces: TraceSummary[] }>(`/traces${query({ kind: 'workflow', search: id, limit: 30 })}`, {
        topics: ['trace'],
    });
    const [run, busy] = useAction(detail.reload);
    const now = useNow();

    if (detail.error && !detail.data) {
        return (
            <Page title="Workflow run" back={{ to: '/workflows', label: 'Workflows' }}>
                <Card>
                    <Empty title="Studio can't find this run" icon="workflow">
                        {detail.error}
                    </Empty>
                </Card>
            </Page>
        );
    }
    const data = detail.data;
    if (!data) {
        return (
            <Page title="Workflow run" back={{ to: '/workflows', label: 'Workflows' }}>
                {null}
            </Page>
        );
    }

    const waiting = data.waits.filter((wait) => wait.is_waiting).map((wait) => wait.token);
    const attributes = Object.entries(data.attributes);

    return (
        <Page
            back={{ to: '/workflows', label: 'Workflows' }}
            title={
                <span className="flex items-center gap-2">
                    <RunStatusBadge status={data.status} />
                    <span className="mono truncate text-sm">{data.workflow}</span>
                </span>
            }
            subtitle={
                <span className="flex flex-wrap items-center gap-x-3">
                    <span className="mono flex items-center text-faint">
                        {data.id}
                        <Copy text={data.id} />
                    </span>
                    {data.created_at && <span>started {ago(data.created_at, now)}</span>}
                    {data.duration_ms !== null && <span>ran for {duration(data.duration_ms)}</span>}
                    {data.connection && (
                        <span>
                            on {data.connection}:{data.queue}
                        </span>
                    )}
                </span>
            }
            actions={
                <>
                    {data.can_retry && (
                        <Button
                            variant="primary"
                            icon="retry"
                            busy={busy}
                            title="Continue the run from the step that failed. Its earlier steps keep their results."
                            onClick={() => run(() => send('POST', `/workflows/${id}/retry`))}
                        >
                            Retry from the failed step
                        </Button>
                    )}
                    {data.can_cancel && (
                        <ConfirmButton
                            icon="stop"
                            busy={busy}
                            confirm="Cancel this run?"
                            onConfirm={() => run(() => send('POST', `/workflows/${id}/cancel`, { reason: 'Cancelled from Studio' }))}
                        >
                            Cancel
                        </ConfirmButton>
                    )}
                </>
            }
        >
            {data.error && (
                <div className="mb-4 flex items-start gap-2 rounded-xl border border-bad/25 bg-bad/10 px-4 py-3 text-[13px] text-bad">
                    <Icon name="alert" className="mt-0.5" />
                    <div>
                        <div className="font-medium">{data.status === 'cancelled' ? 'Cancelled' : 'Failed'}</div>
                        <div className="mono mt-0.5 break-words">{data.error}</div>
                    </div>
                </div>
            )}

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
                <div className="space-y-4">
                    <Card>
                        <CardHeader
                            title="Steps"
                            hint="Each step runs once, and its result is kept. A run that stops continues from the last one."
                        />
                        {data.steps.length === 0 ? (
                            <Empty title="No step has run yet" icon="clock">
                                {data.status === 'pending'
                                    ? 'The run waits for a queue worker to pick it up.'
                                    : 'The run recorded no steps.'}
                            </Empty>
                        ) : (
                            <div className="px-4 py-3">
                                {data.steps.map((step, index) => (
                                    <Step key={`${step.kind}-${step.name}`} step={step} last={index === data.steps.length - 1} now={now} />
                                ))}
                            </div>
                        )}
                    </Card>

                    {waiting.length > 0 && <ResumeForm tokens={waiting} onDone={detail.reload} />}

                    <Card className="overflow-hidden">
                        <CardHeader title="Advances" hint="Each time a queue worker moved the run forward, with its queries and logs" />
                        {traces.data && traces.data.traces.length > 0 ? (
                            <div className="divide-y divide-line">
                                {traces.data.traces.map((trace) => (
                                    <Link
                                        key={trace.id}
                                        to={`/traces/${encodeURIComponent(trace.id)}`}
                                        className="flex h-9 items-center gap-3 px-4 text-xs hover:bg-hover"
                                    >
                                        <Badge tone={trace.is_error ? 'bad' : 'ok'}>{trace.is_error ? 'failed' : 'ok'}</Badge>
                                        <span className="flex-1 text-muted">
                                            {trace.query_count} queries
                                            {trace.mail_count > 0 && `, ${trace.mail_count} mail`}
                                        </span>
                                        <span className="mono text-muted">{duration(trace.duration_ms)}</span>
                                        <span className="w-16 text-right text-faint">{ago(trace.started_at_ms, now)}</span>
                                    </Link>
                                ))}
                            </div>
                        ) : (
                            <div className="px-4 py-3 text-xs text-faint">
                                Studio hasn't captured an advance of this run. Traces come from the worker that ran it, while Studio was
                                installed.
                            </div>
                        )}
                    </Card>
                </div>

                <div className="space-y-4">
                    <Card>
                        <CardHeader title="Input" />
                        <div className="px-4 py-3">
                            {data.purged ? <span className="text-xs text-faint">The run's data was deleted when it finished.</span> : <JsonView value={data.input} />}
                        </div>
                    </Card>
                    {data.output !== undefined && data.output !== null && (
                        <Card>
                            <CardHeader title="Output" />
                            <div className="px-4 py-3">
                                <JsonView value={data.output} />
                            </div>
                        </Card>
                    )}
                    <Card>
                        <CardHeader title="Details" />
                        <div className="px-4 py-2">
                            {data.created_at && <Field label="Started">{dateTime(data.created_at)}</Field>}
                            {data.finished_at && <Field label="Finished">{dateTime(data.finished_at)}</Field>}
                            {data.wake_at && (
                                <Field label="Wakes">
                                    {dateTime(data.wake_at)} <span className="text-faint">({ago(data.wake_at, now)})</span>
                                </Field>
                            )}
                            {attributes.map(([name, value]) => (
                                <Field key={name} label={name}>
                                    <span className="mono">{value}</span>
                                </Field>
                            ))}
                            <Field label="Read from">{data.source === 'database' ? 'the workflow tables' : 'the workflow store'}</Field>
                        </div>
                    </Card>
                    {data.resumes.length > 0 && (
                        <Card>
                            <CardHeader title="Values received" hint="What the run was resumed with, in the order it arrived" />
                            <div className="divide-y divide-line">
                                {data.resumes.map((resume) => (
                                    <div key={`${resume.token}-${resume.number}`} className="px-4 py-2 text-xs">
                                        <div className="mono text-info">{resume.token}</div>
                                        <JsonView value={resume.value} />
                                    </div>
                                ))}
                            </div>
                        </Card>
                    )}
                </div>
            </div>
        </Page>
    );
}

function Step({ step, last, now }: { step: RunStep; last: boolean; now: number }) {
    const [open, setOpen] = useState(false);
    const tone: Tone = step.status === 'completed' ? (step.timed_out ? 'warn' : 'ok') : step.status === 'failed' ? 'bad' : 'info';
    const hasOutput = step.output !== undefined && step.output !== null;
    const colors: Record<string, string> = {
        ok: 'border-ok/40 bg-ok/10 text-ok',
        warn: 'border-warn/40 bg-warn/10 text-warn',
        bad: 'border-bad/40 bg-bad/10 text-bad',
        info: 'border-info/40 bg-info/10 text-info',
    };

    return (
        <div className="flex gap-3">
            <div className="flex flex-col items-center">
                <span className={cx('flex size-7 shrink-0 items-center justify-center rounded-full border', colors[tone])}>
                    <Icon name={STEP_ICONS[step.kind] ?? 'bolt'} size={13} className={step.status === 'pending' ? 'pulse' : undefined} />
                </span>
                {!last && <span className="w-px flex-1 bg-line" />}
            </div>
            <div className={cx('min-w-0 flex-1', last ? 'pb-1' : 'pb-4')}>
                <div
                    onClick={hasOutput ? () => setOpen(!open) : undefined}
                    className={cx('flex min-h-7 items-center gap-2', hasOutput && 'cursor-pointer')}
                >
                    <span className="text-[11px] text-faint">{step.kind}</span>
                    <span className="mono truncate text-[13px] font-medium">{step.name}</span>
                    {step.status === 'failed' && <Badge tone="bad">failed</Badge>}
                    {step.timed_out && <Badge tone="warn">timed out</Badge>}
                    {step.kind === 'step' && step.tries > 1 && <Badge tone="warn">{step.tries} tries</Badge>}
                    <span className="flex-1" />
                    {step.status === 'pending' ? (
                        <span className="text-xs text-info">
                            {step.kind === 'sleep' && step.wake_at
                                ? `wakes ${ago(step.wake_at, now)}`
                                : step.kind === 'step'
                                  ? step.wake_at
                                      ? `tries again ${ago(step.wake_at, now)}`
                                      : 'running'
                                  : step.wake_at
                                    ? `waiting, gives up ${ago(step.wake_at, now)}`
                                    : 'waiting'}
                        </span>
                    ) : (
                        <span className="mono text-xs text-muted">{duration(step.duration_ms)}</span>
                    )}
                    {hasOutput && <Icon name="down" size={12} className={cx('text-faint transition-transform', open && 'rotate-180')} />}
                </div>
                {step.error && <div className="mono mt-1 rounded-md bg-bad/10 px-2 py-1.5 text-xs break-words text-bad">{step.error}</div>}
                {hasOutput && !open && (
                    <div className="mono truncate text-xs text-faint" onClick={() => setOpen(true)}>
                        → {JSON.stringify(step.output)}
                    </div>
                )}
                {hasOutput && open && (
                    <div className="mt-1 rounded-md border border-line bg-bg px-3 py-2">
                        <JsonView value={step.output} />
                    </div>
                )}
            </div>
        </div>
    );
}

function ResumeForm({ tokens, onDone }: { tokens: string[]; onDone: () => void }) {
    const [token, setToken] = useState(tokens[0] ?? '');
    const [value, setValue] = useState('');
    const [run, busy] = useAction(onDone);
    let parsed: unknown;
    let invalid = false;
    try {
        parsed = value.trim() === '' ? null : JSON.parse(value);
    } catch {
        invalid = true;
    }

    return (
        <Card>
            <CardHeader
                title="Resume the run"
                hint="The run waits for a value. Send the JSON its wait decodes, as the application's own `workflow::resume` would."
            />
            <div className="space-y-3 px-4 py-3">
                <div className="flex flex-wrap gap-1.5">
                    {tokens.map((item) => (
                        <button
                            key={item}
                            type="button"
                            onClick={() => setToken(item)}
                            className={cx(
                                'mono cursor-pointer rounded-md border px-2 py-1 text-xs',
                                item === token ? 'border-info/40 bg-info/10 text-info' : 'border-line text-muted hover:text-fg',
                            )}
                        >
                            {item}
                        </button>
                    ))}
                </div>
                <textarea
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    rows={3}
                    spellCheck={false}
                    placeholder={'The value, as JSON: "Approved", or {"approve": true}, or 42'}
                    className={cx(
                        'mono block w-full resize-y rounded-lg border bg-bg px-3 py-2 text-fg placeholder:text-faint',
                        invalid ? 'border-bad/50' : 'border-line focus:border-accent/50',
                    )}
                />
                <div className="flex items-center gap-3">
                    <Button
                        variant="primary"
                        icon="send"
                        busy={busy}
                        disabled={invalid || token === ''}
                        onClick={() => run(() => send('POST', '/workflows/resume', { token, value: parsed }))}
                    >
                        Resume
                    </Button>
                    {invalid ? (
                        <span className="text-xs text-bad">That isn't valid JSON. A string needs its quotes.</span>
                    ) : (
                        <span className="text-xs text-faint">An empty value sends null.</span>
                    )}
                </div>
            </div>
        </Card>
    );
}
