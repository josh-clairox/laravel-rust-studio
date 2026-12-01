import { useState } from 'react';

import { send, useApi } from '../api';
import { ago, count, duration, useNow } from '../format';
import { Page } from '../Page';
import type { FailedJob, PendingJob, QueueDepth, Queues } from '../types';
import {
    Badge,
    Button,
    Card,
    CardHeader,
    ConfirmButton,
    Dot,
    Empty,
    ErrorNote,
    Field,
    JsonView,
    Prose,
    cx,
    useAction,
    useFresh,
    type Tone,
} from '../ui';

export function QueuesPage() {
    const queues = useApi<Queues>('/queues', { topics: ['job', 'workflow'], poll: 3000 });
    const [run, busy] = useAction(queues.reload);
    const now = useNow();
    const data = queues.data;
    // The `sync` and `discard` connections keep no jobs, so they have nothing to show.
    const shown = (data?.queues ?? []).filter((queue) => !['sync', 'discard'].includes(queue.driver));
    const fresh = useFresh(data?.recent_activity.map((attempt) => attempt.id));

    return (
        <Page
            title="Queues"
            subtitle="What waits on each queue, what workers ran lately, and what failed for good"
            actions={
                data && (
                    <>
                        {data.all_paused ? (
                            <Button icon="play" busy={busy} onClick={() => run(() => send('POST', '/queues/continue', { all: true }))}>
                                Resume every queue
                            </Button>
                        ) : (
                            <Button icon="pause" busy={busy} onClick={() => run(() => send('POST', '/queues/pause', { all: true }))}>
                                Pause every queue
                            </Button>
                        )}
                        <ConfirmButton
                            icon="refresh"
                            busy={busy}
                            confirm="Workers will exit. Sure?"
                            title="Tell each worker to exit after its current job, as `queue:restart` does. A process manager, or `laravel dev`, starts it again."
                            onConfirm={() => run(() => send('POST', '/queues/restart'))}
                        >
                            Restart workers
                        </ConfirmButton>
                    </>
                )
            }
        >
            {queues.error && <ErrorNote message={queues.error} />}
            {data?.note && (
                <div className="mb-4 rounded-lg border border-warn/25 bg-warn/10 px-3 py-2 text-xs text-warn">
                    <Prose>{data.note}</Prose>
                </div>
            )}
            {data && (
                <div className="space-y-4">
                    {shown.length === 0 ? (
                        <Card>
                            <Empty title={`The ${data.default_connection} connection keeps no jobs`} icon="queue">
                                It runs each job as it's dispatched. Set <code>QUEUE_CONNECTION=database</code> to queue jobs for a worker,
                                and they show here.
                            </Empty>
                        </Card>
                    ) : (
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
                            {shown.map((queue) => (
                                <QueueCard
                                    key={`${queue.connection}:${queue.queue}`}
                                    queue={queue}
                                    isDefault={queue.connection === data.default_connection}
                                    allPaused={data.all_paused}
                                    onChanged={queues.reload}
                                    now={now}
                                />
                            ))}
                        </div>
                    )}

                    <Card className="overflow-hidden">
                        <CardHeader
                            title="Failed jobs"
                            hint="Jobs that ran out of tries. A retry puts one back on its queue, with all of its tries."
                        >
                            {data.failed_jobs.length > 0 && (
                                <>
                                    <Button icon="retry" busy={busy} onClick={() => run(() => send('POST', '/queues/failed/retry-all'))}>
                                        Retry all
                                    </Button>
                                    <ConfirmButton
                                        icon="trash"
                                        busy={busy}
                                        confirm="Delete them all?"
                                        onConfirm={() => run(() => send('POST', '/queues/failed/flush'))}
                                    >
                                        Delete all
                                    </ConfirmButton>
                                </>
                            )}
                        </CardHeader>
                        {data.failed_jobs.length === 0 ? (
                            <Empty title="No failed jobs" icon="check" />
                        ) : (
                            <div className="divide-y divide-line">
                                {data.failed_jobs.map((job) => (
                                    <FailedJobRow key={job.id} job={job} onChanged={queues.reload} now={now} />
                                ))}
                            </div>
                        )}
                    </Card>

                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                        <div className="space-y-4">
                            <Card className="overflow-hidden">
                                <CardHeader title="Waiting jobs" hint="On the database queues, newest first" />
                                {data.pending_jobs.length === 0 ? (
                                    <Empty title="Nothing is waiting" icon="queue" />
                                ) : (
                                    <div className="divide-y divide-line">
                                        {data.pending_jobs.map((job) => (
                                            <PendingJobRow key={`${job.connection}-${job.id}`} job={job} now={now} />
                                        ))}
                                    </div>
                                )}
                            </Card>

                            {data.batches.length > 0 && (
                                <Card className="overflow-hidden">
                                    <CardHeader title="Batches" hint="Jobs dispatched together, and how far each batch has come" />
                                    <div className="divide-y divide-line">
                                        {data.batches.map((batch) => (
                                            <div key={batch.id} className="flex items-center gap-4 px-4 py-2.5 text-xs">
                                                <div className="w-40 min-w-0">
                                                    <div className="truncate text-[13px] font-medium">{batch.name ?? 'Unnamed batch'}</div>
                                                    <div className="mono truncate text-faint">{batch.id}</div>
                                                </div>
                                                <div className="flex-1">
                                                    <div className="h-1.5 overflow-hidden rounded-full bg-raised">
                                                        <div
                                                            className={cx('h-full rounded-full', batch.failed_jobs > 0 ? 'bg-warn' : 'bg-ok')}
                                                            style={{ width: `${batch.progress_pct}%` }}
                                                        />
                                                    </div>
                                                    <div className="mt-1 text-faint">
                                                        {count(batch.processed_jobs)} of {count(batch.total_jobs)} done
                                                        {batch.failed_jobs > 0 && <span className="text-bad">, {batch.failed_jobs} failed</span>}
                                                    </div>
                                                </div>
                                                <Badge tone={batch.status === 'running' ? 'info' : batch.status === 'finished' ? 'ok' : 'warn'}>
                                                    {batch.status.replace(/_/g, ' ')}
                                                </Badge>
                                                {batch.status === 'running' && (
                                                    <ConfirmButton
                                                        icon="stop"
                                                        busy={busy}
                                                        confirm="Cancel the batch?"
                                                        onConfirm={() => run(() => send('POST', `/queues/batches/${batch.id}/cancel`))}
                                                    >
                                                        Cancel
                                                    </ConfirmButton>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </Card>
                            )}
                        </div>

                        <Card className="self-start overflow-hidden">
                            <CardHeader title="Latest attempts" hint="What the queue workers ran, as they reported it" />
                            {data.recent_activity.length === 0 ? (
                                <Empty title="No attempts captured yet" icon="clock">
                                    Start a worker with <code>laravel queue:work</code>, and each job it runs shows here.
                                </Empty>
                            ) : (
                                <div className="divide-y divide-line">
                                    {data.recent_activity.slice(0, 40).map((attempt) => (
                                        <div key={attempt.id} className={cx('px-4 py-2', fresh(attempt.id))}>
                                            <div className="flex items-center gap-2 text-xs">
                                                <Badge tone={outcomeTone(attempt.outcome)}>{attempt.outcome}</Badge>
                                                <span className="mono min-w-0 flex-1 truncate">{jobName(attempt.name)}</span>
                                                {attempt.attempt > 1 && <span className="text-faint">try {attempt.attempt}</span>}
                                                <span className="mono text-muted">{duration(attempt.duration_ms)}</span>
                                                <span className="w-14 text-right text-[11px] text-faint">{ago(attempt.timestamp_ms, now)}</span>
                                            </div>
                                            {attempt.error && <div className="mono mt-1 truncate text-xs text-bad">{attempt.error}</div>}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </Card>
                    </div>
                </div>
            )}
        </Page>
    );
}

/** The job that advances a workflow run goes by an internal name. */
function jobName(name: string): string {
    return name.startsWith('laravel.workflow.advance') ? 'workflow advance' : name;
}

function outcomeTone(outcome: string): Tone {
    if (outcome === 'succeeded') {
        return 'ok';
    }
    if (outcome === 'failed') {
        return 'bad';
    }

    return outcome === 'retrying' || outcome === 'released' ? 'warn' : 'neutral';
}

function QueueCard({
    queue,
    isDefault,
    allPaused,
    onChanged,
    now,
}: {
    queue: QueueDepth;
    isDefault: boolean;
    allPaused: boolean;
    onChanged: () => void;
    now: number;
}) {
    const [run, busy] = useAction(onChanged);
    const body = { connection: queue.connection, queue: queue.queue };

    return (
        <Card className="px-4 py-3">
            <div className="flex items-center gap-2">
                <Dot tone={queue.error ? 'bad' : queue.paused ? 'warn' : 'ok'} />
                <span className="mono text-[13px] font-semibold">
                    {queue.connection}:{queue.queue}
                </span>
                {isDefault && <Badge>default</Badge>}
                {queue.paused && <Badge tone="warn">paused</Badge>}
                <span className="flex-1" />
                {!allPaused &&
                    (queue.paused ? (
                        <Button icon="play" busy={busy} onClick={() => run(() => send('POST', '/queues/continue', body))}>
                            Resume
                        </Button>
                    ) : (
                        <Button variant="ghost" icon="pause" busy={busy} onClick={() => run(() => send('POST', '/queues/pause', body))}>
                            Pause
                        </Button>
                    ))}
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2">
                {(
                    [
                        ['Waiting', queue.pending],
                        ['Running', queue.reserved],
                        ['Delayed', queue.delayed],
                    ] as const
                ).map(([label, value]) => (
                    <div key={label}>
                        <div className="text-xl leading-7 font-semibold tabular-nums">
                            {queue.approximate && '~'}
                            {count(value)}
                        </div>
                        <div className="text-[11px] text-faint">{label}</div>
                    </div>
                ))}
            </div>
            {queue.error ? (
                <div className="mt-2 text-[11px] text-bad" title={queue.error}>
                    Studio couldn't read this queue: {queue.error.split('\n')[0]}
                </div>
            ) : (
                <div className="mt-2 text-[11px] text-faint">
                    {queue.oldest_pending ? `The oldest was dispatched ${ago(queue.oldest_pending, now)}.` : `${queue.driver} driver`}
                </div>
            )}
        </Card>
    );
}

function FailedJobRow({ job, onChanged, now }: { job: FailedJob; onChanged: () => void; now: number }) {
    const [open, setOpen] = useState(false);
    const [run, busy] = useAction(onChanged);

    return (
        <div>
            <div onClick={() => setOpen(!open)} className="flex min-h-12 cursor-pointer items-center gap-3 px-4 py-2 hover:bg-hover">
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                        <span className="mono truncate text-[13px] font-medium">{job.display_name ?? job.job_name}</span>
                        <span className="text-xs text-faint">
                            {job.connection}:{job.queue}
                        </span>
                    </div>
                    <div className="mono truncate text-xs text-bad">{job.error.split('\n')[0]}</div>
                </div>
                <span className="text-[11px] text-faint">{ago(job.failed_at, now)}</span>
                <Button
                    icon="retry"
                    busy={busy}
                    onClick={(event) => {
                        event.stopPropagation();
                        run(() => send('POST', `/queues/failed/${job.id}/retry`));
                    }}
                >
                    Retry
                </Button>
                <span onClick={(event) => event.stopPropagation()}>
                    <ConfirmButton variant="ghost" icon="trash" busy={busy} confirm="Delete?" onConfirm={() => run(() => send('DELETE', `/queues/failed/${job.id}`))}>
                        Delete
                    </ConfirmButton>
                </span>
            </div>
            {open && (
                <div className="border-t border-line bg-bg/60 px-4 py-3">
                    <pre className="mb-3 rounded-lg border border-bad/20 bg-bad/5 px-3 py-2 whitespace-pre-wrap break-words text-bad">{job.error}</pre>
                    <Field label="Job">
                        <span className="mono">{job.job_name}</span>
                    </Field>
                    <Field label="Job ID">
                        <span className="mono">{job.job_id}</span>
                    </Field>
                    {job.batch_id && (
                        <Field label="Batch">
                            <span className="mono">{job.batch_id}</span>
                        </Field>
                    )}
                    <Field label="Data">
                        <JsonView value={job.data} />
                    </Field>
                </div>
            )}
        </div>
    );
}

function PendingJobRow({ job, now }: { job: PendingJob; now: number }) {
    const [open, setOpen] = useState(false);
    const tone: Tone = job.state === 'reserved' ? 'accent' : job.state === 'delayed' ? 'info' : 'neutral';
    const label = job.state === 'reserved' ? 'running' : job.state === 'pending' ? 'waiting' : job.state;

    return (
        <div>
            <div onClick={() => setOpen(!open)} className="flex h-10 cursor-pointer items-center gap-3 px-4 text-xs hover:bg-hover">
                <div className="w-16 shrink-0">
                    <Badge tone={tone}>{label}</Badge>
                </div>
                <span className="mono min-w-0 flex-1 truncate text-[12.5px]">{job.display_name ?? job.job_name}</span>
                {job.attempts > 0 && <span className="text-faint">tried {job.attempts}×</span>}
                <span className="text-faint">{job.queue}</span>
                <span className="min-w-20 shrink-0 text-right text-[11px] whitespace-nowrap text-faint">
                    {job.state === 'delayed' ? `due ${ago(job.available_at, now)}` : ago(job.created_at, now)}
                </span>
            </div>
            {open && (
                <div className="border-t border-line bg-bg/60 px-4 py-2">
                    <Field label="Job">
                        <span className="mono">{job.job_name}</span>
                    </Field>
                    <Field label="Data">
                        <JsonView value={job.data} />
                    </Field>
                </div>
            )}
        </div>
    );
}
