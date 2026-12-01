import { useState } from 'react';

import { query, useApi } from '../api';
import { clock } from '../format';
import { Page } from '../Page';
import { Link, useSearchParam } from '../router';
import type { LogLine } from '../types';
import { Card, Empty, ErrorNote, Field, JsonView, SearchInput, Segmented, cx, useFresh } from '../ui';

const LEVELS: Record<LogLine['level'], string> = {
    error: 'text-bad',
    warn: 'text-warn',
    info: 'text-info',
    debug: 'text-faint',
    trace: 'text-faint',
};

export function Logs() {
    const [level, setLevel] = useSearchParam('level');
    const [search, setSearch] = useSearchParam('search');
    const logs = useApi<{ logs: LogLine[] }>(`/logs${query({ level, search, limit: 400 })}`, { topics: ['log'] });
    const list = logs.data?.logs ?? [];

    return (
        <Page
            title="Logs"
            subtitle="What the application logged, from the web server and its workers alike"
            actions={
                <>
                    <Segmented
                        value={level}
                        onChange={setLevel}
                        options={[
                            { value: '', label: 'All' },
                            { value: 'error', label: 'Error' },
                            { value: 'warn', label: 'Warn' },
                            { value: 'info', label: 'Info' },
                            { value: 'debug', label: 'Debug' },
                        ]}
                    />
                    <SearchInput value={search} onChange={setSearch} placeholder="Message or target" />
                </>
            }
        >
            <Card>
                {logs.error && <ErrorNote message={logs.error} />}
                {logs.data && list.length === 0 && (
                    <Empty title={level || search ? 'No lines match' : 'Nothing logged yet'} icon="logs">
                        Studio keeps the application's own lines from <code>debug</code> up, Laravel's from <code>info</code> up, and other
                        crates' warnings and errors.
                    </Empty>
                )}
                {list.length > 0 && <LogList logs={list} linkTraces />}
            </Card>
        </Page>
    );
}

export function LogList({ logs, linkTraces }: { logs: LogLine[]; linkTraces?: boolean }) {
    const [open, setOpen] = useState<number | null>(null);
    const fresh = useFresh(logs.map((log) => log.id));

    return (
        <div className="divide-y divide-line/60 py-1">
            {logs.map((log) => {
                const fields = Object.entries(log.fields);

                return (
                    <div key={log.id}>
                        <div
                            onClick={() => setOpen(open === log.id ? null : log.id)}
                            className={cx('mono flex cursor-pointer items-baseline gap-3 px-4 py-1 hover:bg-hover', fresh(log.id))}
                        >
                            <span className="shrink-0 text-faint tabular-nums">{clock(log.timestamp_ms)}</span>
                            <span className={cx('w-11 shrink-0 font-semibold uppercase', LEVELS[log.level])}>{log.level}</span>
                            <span className="hidden w-44 shrink-0 truncate text-faint lg:block" title={log.target}>
                                {log.target}
                            </span>
                            <span className="min-w-0 flex-1 break-words">
                                {log.message}
                                {fields.slice(0, 4).map(([name, value]) => (
                                    <span key={name} className="ml-2 text-faint">
                                        {name}=<span className="text-muted">{typeof value === 'string' ? value : JSON.stringify(value)}</span>
                                    </span>
                                ))}
                            </span>
                        </div>
                        {open === log.id && (
                            <div className="border-y border-line bg-bg/60 px-4 py-2">
                                <Field label="Target">
                                    <span className="mono">{log.target}</span>
                                </Field>
                                {fields.map(([name, value]) => (
                                    <Field key={name} label={name}>
                                        <JsonView value={value} />
                                    </Field>
                                ))}
                                {linkTraces && log.trace_id && (
                                    <Field label="Trace">
                                        <Link to={`/traces/${encodeURIComponent(log.trace_id)}`} className="text-accent hover:underline">
                                            Open the trace this was logged in →
                                        </Link>
                                    </Field>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}
