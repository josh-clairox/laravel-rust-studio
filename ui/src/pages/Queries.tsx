import { useMemo, useState } from 'react';

import { boot, query, useApi } from '../api';
import { ago, count, duration, useNow } from '../format';
import { Page } from '../Page';
import { Link, useSearchParam } from '../router';
import type { Query } from '../types';
import { Badge, Card, Duration, Empty, ErrorNote, Field, Location, SearchInput, Segmented, Sql, Toggle, cx, useFresh } from '../ui';

export function Queries() {
    const [filter, setFilter] = useSearchParam('show');
    const [search, setSearch] = useSearchParam('search');
    const [vendor, setVendor] = useSearchParam('vendor');
    const queries = useApi<{ queries: Query[] }>(
        `/queries${query({
            slow: filter === 'slow',
            duplicates: filter === 'repeated',
            writes: filter === 'writes',
            app: vendor !== 'true',
            search,
            limit: 300,
        })}`,
        { topics: ['query'] },
    );
    const list = queries.data?.queries ?? [];
    const total = list.reduce((sum, item) => sum + item.duration_ms, 0);

    return (
        <Page
            title="Queries"
            subtitle={
                list.length > 0
                    ? `${count(list.length)} queries, ${duration(total)} in all. Slow means over ${boot.slowQueryMs}ms.`
                    : 'Every SQL statement the application ran, with the line of code that built it'
            }
            // The framework runs queries of its own, for sessions, the cache, queues, and workflows.
            actions={
                <>
                    <Segmented
                        value={filter}
                        onChange={setFilter}
                        options={[
                            { value: '', label: 'All' },
                            { value: 'slow', label: 'Slow' },
                            { value: 'repeated', label: 'N+1' },
                            { value: 'writes', label: 'Writes' },
                        ]}
                    />
                    <Toggle checked={vendor === 'true'} onChange={(checked) => setVendor(checked ? 'true' : '')}>
                        The framework's too
                    </Toggle>
                    <SearchInput value={search} onChange={setSearch} placeholder="SQL, table, or file" />
                </>
            }
        >
            <Card>
                {queries.error && <ErrorNote message={queries.error} />}
                {queries.data && list.length === 0 && (
                    <Empty title={filter || search ? 'No queries match' : 'No queries yet'} icon="database">
                        {filter === 'repeated'
                            ? 'No request repeated the same read. When one does, it shows here with the line that runs the query in a loop.'
                            : 'Queries show here as the application runs them, each with its duration and the line of code that built it.'}
                    </Empty>
                )}
                {list.length > 0 && <QueryList queries={list} linkTraces />}
            </Card>
        </Page>
    );
}

export function QueryList({ queries, linkTraces }: { queries: Query[]; linkTraces?: boolean }) {
    const [open, setOpen] = useState<number | null>(null);
    const now = useNow();
    const fresh = useFresh(queries.map((item) => item.id));

    // How many times each trace ran each read, to mark the repeats.
    const repeats = useMemo(() => {
        const counts = new Map<string, number>();
        for (const item of queries) {
            if (item.trace_id && !item.vendor && !item.is_write) {
                const key = `${item.trace_id}|${item.normalized_sql}`;
                counts.set(key, (counts.get(key) ?? 0) + 1);
            }
        }
        return counts;
    }, [queries]);

    return (
        <div className="divide-y divide-line">
            {queries.map((item) => {
                const times = repeats.get(`${item.trace_id}|${item.normalized_sql}`) ?? 0;

                return (
                    <div key={item.id} className={cx(item.vendor && 'opacity-60')}>
                        <div
                            onClick={() => setOpen(open === item.id ? null : item.id)}
                            className={cx('flex min-h-10 cursor-pointer items-center gap-3 px-4 py-1.5 hover:bg-hover', fresh(item.id))}
                        >
                            <div className="w-16 shrink-0">
                                <Badge tone={item.is_error ? 'bad' : item.is_write ? 'violet' : 'info'}>{item.operation ?? 'SQL'}</Badge>
                            </div>
                            <div className="min-w-0 flex-1">
                                <Sql sql={item.sql} inline />
                                {item.location && !item.vendor && (
                                    <div className="mt-0.5 text-[11px]">
                                        <Location location={item.location} />
                                    </div>
                                )}
                            </div>
                            {times > 2 && <Badge tone="warn">N+1 ×{times}</Badge>}
                            {item.is_slow && <Badge tone="warn">slow</Badge>}
                            {item.vendor && <Badge>{item.vendor}</Badge>}
                            <div className="w-16 shrink-0 text-right">
                                <Duration ms={item.duration_ms} slow={boot.slowQueryMs} />
                            </div>
                            {linkTraces && (
                                <div className="w-16 shrink-0 text-right text-[11px] text-faint tabular-nums">{ago(item.started_at_ms, now)}</div>
                            )}
                        </div>
                        {open === item.id && (
                            <div className="border-t border-line bg-bg/60 px-4 py-3">
                                <div className="mb-3 rounded-lg border border-line bg-bg px-3 py-2.5">
                                    <Sql sql={item.sql} />
                                </div>
                                {item.location && (
                                    <Field label={item.vendor ? `Built in ${item.vendor}` : 'Built at'}>
                                        <Location location={item.location} vendor={item.vendor} />
                                    </Field>
                                )}
                                {item.bindings && item.bindings.length > 0 && (
                                    <Field label="Bindings">
                                        <div className="flex flex-wrap gap-1.5">
                                            {item.bindings.map((binding, index) => (
                                                <Badge key={index} title="A bound value is hidden unless the query binds it with bind_visible">
                                                    <span className="text-faint">?{index + 1}</span>
                                                    {binding.value ?? binding.type_name}
                                                </Badge>
                                            ))}
                                        </div>
                                    </Field>
                                )}
                                <Field label="Connection">
                                    {item.connection} <span className="text-faint">({item.driver})</span>
                                    {item.joined_transaction && <span className="ml-2 text-faint">in a transaction</span>}
                                </Field>
                                {item.error && <Field label="Error">{item.error}</Field>}
                                {linkTraces && item.trace_id && (
                                    <Field label="Trace">
                                        <Link to={`/traces/${encodeURIComponent(item.trace_id)}`} className="text-accent hover:underline">
                                            Open the trace this query ran in →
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
