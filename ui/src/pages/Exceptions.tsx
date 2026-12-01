import { query, useApi } from '../api';
import { ago, dateTime, shortType, useNow } from '../format';
import { Page } from '../Page';
import { Link, useSearchParam } from '../router';
import type { Exception } from '../types';
import { Badge, Card, Empty, ErrorNote, Field, JsonView, Location, SearchInput, cx, useFresh } from '../ui';

export function Exceptions() {
    const [search, setSearch] = useSearchParam('search');
    const [selected, setSelected] = useSearchParam('id');
    const exceptions = useApi<{ exceptions: Exception[] }>(`/exceptions${query({ search, limit: 200 })}`, { topics: ['exception'] });
    const list = exceptions.data?.exceptions ?? [];
    const current = list.find((exception) => String(exception.id) === selected) ?? list[0];
    const now = useNow();
    const fresh = useFresh(exceptions.data?.exceptions.map((exception) => exception.id));

    return (
        <Page
            title="Exceptions"
            subtitle="Every error and panic the application reported, with where it was raised and what caused it"
            actions={<SearchInput value={search} onChange={setSearch} placeholder="Message, type, or file" />}
        >
            {exceptions.error && <ErrorNote message={exceptions.error} />}
            {exceptions.data && list.length === 0 && (
                <Card>
                    <Empty title={search ? 'No errors match' : 'No errors'} icon="check">
                        When a handler returns an error, a job fails, or anything panics, it shows here with its source line.
                    </Empty>
                </Card>
            )}
            {list.length > 0 && current && (
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
                    <Card className="self-start overflow-hidden">
                        <div className="divide-y divide-line">
                            {list.map((exception) => (
                                <button
                                    key={exception.id}
                                    type="button"
                                    onClick={() => setSelected(String(exception.id))}
                                    className={cx(
                                        'block w-full cursor-pointer px-4 py-2.5 text-left',
                                        exception.id === current.id ? 'bg-accent/10' : 'hover:bg-hover',
                                        fresh(exception.id),
                                    )}
                                >
                                    <div className="flex items-center gap-2">
                                        <span className="mono truncate text-[12.5px] font-semibold text-bad">{shortType(exception.error_type)}</span>
                                        <span className="flex-1" />
                                        <span className="shrink-0 text-[11px] text-faint tabular-nums">{ago(exception.timestamp_ms, now)}</span>
                                    </div>
                                    <div className="truncate text-xs text-muted">{exception.message}</div>
                                    {exception.path && (
                                        <div className="mono mt-0.5 truncate text-[11px] text-faint">
                                            {exception.method} {exception.path}
                                        </div>
                                    )}
                                </button>
                            ))}
                        </div>
                    </Card>
                    <ExceptionCard exception={current} />
                </div>
            )}
        </Page>
    );
}

export function ExceptionCard({ exception }: { exception: Exception }) {
    const context = Object.entries(exception.context);

    return (
        <Card className="self-start">
            <div className="border-b border-line px-4 py-3">
                <div className="flex items-center gap-2">
                    <Badge tone="bad">{exception.error_type.includes('Panic') ? 'panic' : 'error'}</Badge>
                    <span className="mono truncate text-[13px] font-semibold" title={exception.error_type}>
                        {exception.error_type}
                    </span>
                </div>
                <div className="mt-2 text-sm leading-6 break-words">{exception.message}</div>
            </div>

            <div className="px-4 py-3">
                {exception.location && (
                    <Field label="Raised at">
                        <Location location={exception.location} />
                    </Field>
                )}
                {exception.path && (
                    <Field label="Request">
                        <span className="mono">
                            {exception.method} {exception.path}
                        </span>
                        {exception.route && exception.route !== exception.path && (
                            <span className="mono ml-2 text-faint">route {exception.route}</span>
                        )}
                    </Field>
                )}
                <Field label="When">{dateTime(exception.timestamp_ms)}</Field>
                {exception.trace_id && (
                    <Field label="Trace">
                        <Link to={`/traces/${encodeURIComponent(exception.trace_id)}`} className="text-accent hover:underline">
                            See what led up to it →
                        </Link>
                    </Field>
                )}
            </div>

            {exception.causes.length > 0 && (
                <div className="border-t border-line px-4 py-3">
                    <div className="mb-2 text-[11px] font-semibold tracking-wider text-faint uppercase">Caused by</div>
                    <ol className="space-y-1.5">
                        {exception.causes.map((cause, index) => (
                            <li key={index} className="flex gap-2 text-xs">
                                <span className="mono shrink-0 text-faint">{index + 1}.</span>
                                <span className="mono break-words">{cause}</span>
                            </li>
                        ))}
                    </ol>
                </div>
            )}

            {context.length > 0 && (
                <div className="border-t border-line px-4 py-3">
                    <div className="mb-1 text-[11px] font-semibold tracking-wider text-faint uppercase">Context</div>
                    {context.map(([name, value]) => (
                        <Field key={name} label={name}>
                            <JsonView value={value} />
                        </Field>
                    ))}
                </div>
            )}
        </Card>
    );
}
