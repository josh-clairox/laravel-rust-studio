import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ButtonHTMLAttributes,
    type ReactNode,
} from 'react';

import { duration, formatSql, splitLocation } from './format';
import type { Json } from './types';

export function cx(...classes: (string | false | null | undefined)[]): string {
    return classes.filter(Boolean).join(' ');
}

/**
 * Which of a list's rows arrived since the list first loaded, for the rows to flash as they come in.
 * The rows a page opens with are not news.
 */
export function useFresh(ids: (string | number)[] | undefined): (id: string | number) => string | undefined {
    const seen = useRef<Set<string | number> | null>(null);
    const fresh = new Set<string | number>();
    if (ids !== undefined) {
        if (seen.current !== null) {
            for (const id of ids) {
                if (!seen.current.has(id)) {
                    fresh.add(id);
                }
            }
        }
    }

    useEffect(() => {
        if (ids !== undefined) {
            seen.current = new Set([...(seen.current ?? []), ...ids]);
        }
    });

    return (id) => (fresh.has(id) ? 'arrive' : undefined);
}

// ---- Icons ----

const ICONS = {
    overview: 'M3 13h8V3H3zm0 8h8v-6H3zm10 0h8V11h-8zm0-18v6h8V3z',
    requests: 'M4 6h16M4 12h10M4 18h16',
    database:
        'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.600-3 8-3M4 6v6c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12v6c0 1.700 3.600 3 8 3s8-1.300 8-3v-6',
    alert: 'M12 9v4m0 4h.01M10.300 3.900 1.800 18a2 2 0 0 0 1.700 3h17a2 2 0 0 0 1.700-3L13.700 3.900a2 2 0 0 0-3.400 0',
    logs: 'M4 5h16M4 10h16M4 15h10M4 20h7',
    mail: 'M3 6h18v12H3zm0 0 9 7 9-7',
    workflow: 'M6 3v6a3 3 0 0 0 3 3h6a3 3 0 0 1 3 3v6M6 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4m12 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4M6 9v12',
    queue: 'M4 7h16M4 12h16M4 17h16M8 4v16',
    agent: 'M12 2v3m-6 4h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2m3 5h.01M15 14h.01M9 18h6',
    check: 'm5 12 5 5L20 7',
    x: 'M6 6l12 12M18 6 6 18',
    copy: 'M9 9h10v10H9zM5 15V5h10',
    refresh: 'M4 4v6h6M20 20v-6h-6M5.600 15a7 7 0 0 0 12.800 2.300M18.400 9A7 7 0 0 0 5.600 6.700',
    play: 'M7 5v14l12-7z',
    pause: 'M7 5v14M17 5v14',
    retry: 'M4 12a8 8 0 1 0 2.400-5.700M4 4v5h5',
    trash: 'M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13',
    chevron: 'm9 6 6 6-6 6',
    down: 'm6 9 6 6 6-6',
    clock: 'M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
    bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
    sun: 'M12 4V2m0 20v-2m8-8h2M2 12h2m13.700-5.700 1.400-1.400M4.900 19.100l1.400-1.400m0-11.400L4.900 4.900m14.200 14.200-1.400-1.400M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
    moon: 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500',
    external: 'M14 4h6v6m0-6-9 9M10 6H5v13h13v-5',
    search: 'm20 20-4.500-4.500M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
    send: 'M4 12 20 4l-6 16-3-7z',
    stop: 'M6 6h12v12H6z',
    code: 'm8 6-6 6 6 6m8-12 6 6-6 6',
    link: 'M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1',
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 15, className }: { name: IconName; size?: number; className?: string }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={cx('shrink-0', className)}
            aria-hidden
        >
            <path d={ICONS[name]} />
        </svg>
    );
}

// ---- Small pieces ----

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'accent' | 'violet' | 'teal' | 'pink';

const TONES: Record<Tone, string> = {
    neutral: 'bg-raised text-muted border-line',
    ok: 'bg-ok/10 text-ok border-ok/20',
    warn: 'bg-warn/10 text-warn border-warn/20',
    bad: 'bg-bad/10 text-bad border-bad/25',
    info: 'bg-info/10 text-info border-info/20',
    accent: 'bg-accent/10 text-accent border-accent/25',
    violet: 'bg-violet/10 text-violet border-violet/20',
    teal: 'bg-teal/10 text-teal border-teal/20',
    pink: 'bg-pink/10 text-pink border-pink/20',
};

export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
    return (
        <span
            title={title}
            className={cx(
                'inline-flex items-center gap-1 rounded-md border px-1.5 py-px text-[11px] font-medium leading-4 whitespace-nowrap',
                TONES[tone],
            )}
        >
            {children}
        </span>
    );
}

export function statusTone(status: number | undefined | null, failed = false): Tone {
    if (status === undefined || status === null) {
        return failed ? 'bad' : 'neutral';
    }
    if (status >= 500) {
        return 'bad';
    }
    if (status >= 400) {
        return 'warn';
    }
    if (status >= 300) {
        return 'info';
    }

    return 'ok';
}

export function Dot({ tone, pulse }: { tone: Tone; pulse?: boolean }) {
    const colors: Record<Tone, string> = {
        neutral: 'bg-faint',
        ok: 'bg-ok',
        warn: 'bg-warn',
        bad: 'bg-bad',
        info: 'bg-info',
        accent: 'bg-accent',
        violet: 'bg-violet',
        teal: 'bg-teal',
        pink: 'bg-pink',
    };

    return <span className={cx('inline-block size-1.5 shrink-0 rounded-full', colors[tone], pulse && 'pulse')} />;
}

export function Button({
    variant = 'default',
    busy,
    icon,
    children,
    className,
    ...rest
}: {
    variant?: 'default' | 'primary' | 'danger' | 'ghost';
    busy?: boolean;
    icon?: IconName;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
    const variants = {
        default: 'border-line bg-raised text-fg hover:bg-hover',
        primary: 'border-accent/60 bg-accent text-white hover:brightness-110',
        danger: 'border-bad/30 bg-bad/10 text-bad hover:bg-bad/20',
        ghost: 'border-transparent text-muted hover:bg-hover hover:text-fg',
    };

    return (
        <button
            type="button"
            disabled={busy || rest.disabled}
            className={cx(
                'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-default disabled:opacity-50',
                variants[variant],
                className,
            )}
            {...rest}
        >
            {icon && <Icon name={busy ? 'refresh' : icon} size={13} className={busy ? 'spin' : undefined} />}
            {children}
        </button>
    );
}

/** A button for an action that can't be undone: the first click arms it, and the second acts. */
export function ConfirmButton({
    children,
    confirm = 'Sure?',
    onConfirm,
    ...rest
}: { confirm?: string; onConfirm: () => void } & Omit<Parameters<typeof Button>[0], 'onClick'>) {
    const [armed, setArmed] = useState(false);

    useEffect(() => {
        if (!armed) {
            return;
        }
        const timer = setTimeout(() => setArmed(false), 3000);

        return () => clearTimeout(timer);
    }, [armed]);

    return (
        <Button
            {...rest}
            variant={armed ? 'danger' : rest.variant}
            onClick={() => {
                if (armed) {
                    setArmed(false);
                    onConfirm();
                } else {
                    setArmed(true);
                }
            }}
        >
            {armed ? confirm : children}
        </Button>
    );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={cx('rounded-xl border border-line bg-panel', className)}>{children}</div>;
}

export function CardHeader({ title, hint, children }: { title: ReactNode; hint?: ReactNode; children?: ReactNode }) {
    return (
        <div className="flex min-h-11 items-center gap-3 border-b border-line px-4 py-2">
            <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold">{title}</div>
                {hint && <div className="text-xs leading-4 text-faint">{hint}</div>}
            </div>
            {children}
        </div>
    );
}

export function Empty({ title, children, icon = 'search' }: { title: string; children?: ReactNode; icon?: IconName }) {
    return (
        <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
            <div className="flex size-9 items-center justify-center rounded-full border border-line bg-raised text-faint">
                <Icon name={icon} size={16} />
            </div>
            <div className="text-[13px] font-medium">{title}</div>
            {children && <div className="max-w-md text-xs leading-5 text-muted">{children}</div>}
        </div>
    );
}

/** Text from the API, with the parts it puts between backticks set as code. */
export function Prose({ children }: { children: string }) {
    return <>{children.split('`').map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part))}</>;
}

export function ErrorNote({ message }: { message: string }) {
    return (
        <div className="m-4 rounded-lg border border-bad/25 bg-bad/10 px-3 py-2 text-xs text-bad">
            Studio couldn't load this: {message}
        </div>
    );
}

export function Segmented<T extends string>({
    value,
    onChange,
    options,
}: {
    value: T;
    onChange: (value: T) => void;
    options: { value: T; label: ReactNode; count?: number }[];
}) {
    return (
        <div className="inline-flex h-7 items-center rounded-md border border-line bg-raised p-0.5">
            {options.map((option) => (
                <button
                    key={option.value}
                    type="button"
                    onClick={() => onChange(option.value)}
                    className={cx(
                        'flex h-full cursor-pointer items-center gap-1.5 rounded px-2 text-xs font-medium whitespace-nowrap transition-colors',
                        value === option.value ? 'bg-panel text-fg shadow-sm' : 'text-muted hover:text-fg',
                    )}
                >
                    {option.label}
                    {option.count !== undefined && option.count > 0 && (
                        <span className="text-[10px] text-faint tabular-nums">{option.count}</span>
                    )}
                </button>
            ))}
        </div>
    );
}

export function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
    return (
        <button
            type="button"
            onClick={() => onChange(!checked)}
            className={cx(
                'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs font-medium whitespace-nowrap transition-colors',
                checked ? 'border-accent/40 bg-accent/10 text-accent' : 'border-line bg-raised text-muted hover:text-fg',
            )}
        >
            {children}
        </button>
    );
}

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
    const [text, setText] = useState(value);

    // The URL holds the filter, and typing shouldn't rewrite it on every key.
    useEffect(() => setText(value), [value]);
    useEffect(() => {
        if (text === value) {
            return;
        }
        const timer = setTimeout(() => onChange(text), 250);

        return () => clearTimeout(timer);
    }, [text, value, onChange]);

    return (
        <label className="flex h-7 w-56 items-center gap-1.5 rounded-md border border-line bg-raised px-2 text-faint focus-within:border-accent/50">
            <Icon name="search" size={13} />
            <input
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={placeholder}
                className="w-full bg-transparent text-xs text-fg placeholder:text-faint"
            />
        </label>
    );
}

export function Copy({ text, label }: { text: string; label?: string }) {
    const [copied, setCopied] = useState(false);

    return (
        <button
            type="button"
            title="Copy"
            onClick={(event) => {
                event.stopPropagation();
                void navigator.clipboard.writeText(text).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                });
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[11px] text-faint hover:bg-hover hover:text-fg"
        >
            <Icon name={copied ? 'check' : 'copy'} size={12} className={copied ? 'text-ok' : undefined} />
            {label}
        </button>
    );
}

/** A line of the application's source, as `src/http/handlers/posts.rs:12:5`. A dependency's line is dimmed. */
export function Location({ location, vendor }: { location: string; vendor?: string }) {
    const [file, line] = splitLocation(location);
    // Studio writes a dependency's path from its package directory, as `laravel-rust-workflow-0.1.3/src/…`.
    vendor ??= /^[\w-]+-\d+\.\d+\.\d+[^/]*\//.test(location) ? 'a dependency' : undefined;

    return (
        <span className="mono inline-flex max-w-full items-center gap-1" title={location}>
            <Icon name="code" size={12} className="text-faint" />
            <span className={cx('truncate', vendor ? 'text-faint' : 'text-info')} style={{ direction: 'rtl' }}>
                <bdi>{file}</bdi>
            </span>
            {line && <span className="text-faint">:{line}</span>}
            <Copy text={location} />
        </span>
    );
}

export function Duration({ ms, slow }: { ms: number | null | undefined; slow?: number }) {
    const tone = ms !== null && ms !== undefined && slow !== undefined && ms >= slow ? 'text-warn' : 'text-muted';

    return <span className={cx('mono tabular-nums', tone)}>{duration(ms)}</span>;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex gap-3 py-1 text-xs">
            <div className="w-28 shrink-0 text-faint">{label}</div>
            <div className="min-w-0 flex-1 break-words">{children}</div>
        </div>
    );
}

export function Tabs<T extends string>({
    value,
    onChange,
    tabs,
}: {
    value: T;
    onChange: (value: T) => void;
    tabs: { value: T; label: string; count?: number; tone?: Tone }[];
}) {
    return (
        <div className="flex gap-1 border-b border-line px-3">
            {tabs.map((tab) => (
                <button
                    key={tab.value}
                    type="button"
                    onClick={() => onChange(tab.value)}
                    className={cx(
                        '-mb-px flex h-9 cursor-pointer items-center gap-1.5 border-b-2 px-2 text-xs font-medium transition-colors',
                        value === tab.value ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg',
                    )}
                >
                    {tab.label}
                    {tab.count !== undefined && tab.count > 0 && (
                        <span
                            className={cx(
                                'rounded px-1 text-[10px] tabular-nums',
                                tab.tone === 'bad' ? 'bg-bad/15 text-bad' : 'bg-raised text-muted',
                            )}
                        >
                            {tab.count}
                        </span>
                    )}
                </button>
            ))}
        </div>
    );
}

// ---- Code ----

const SQL_TOKENS = /('(?:''|[^'])*')|(\?|\$\d+)|\b(\d+(?:\.\d+)?)\b|(`[^`]*`|"[^"]*")|\b([A-Z]{2,}(?: [A-Z]{2,})?)\b/g;

/** A statement, broken at its clauses and colored. */
export function Sql({ sql, inline }: { sql: string; inline?: boolean }) {
    const text = inline ? sql : formatSql(sql);
    const parts: ReactNode[] = [];
    let last = 0;
    for (const match of text.matchAll(SQL_TOKENS)) {
        parts.push(text.slice(last, match.index));
        const kind = match[1] ? 'string' : match[2] ? 'placeholder' : match[3] ? 'number' : match[4] ? 'name' : 'keyword';
        parts.push(
            <span key={match.index} className={`sql-${kind}`}>
                {match[0]}
            </span>,
        );
        last = match.index + match[0].length;
    }
    parts.push(text.slice(last));

    if (inline) {
        return <code className="block truncate text-muted">{parts}</code>;
    }

    return <pre className="overflow-x-auto whitespace-pre-wrap break-words leading-5">{parts}</pre>;
}

export function CodeBlock({ children, copy }: { children: string; copy?: boolean }) {
    return (
        <div className="group relative rounded-lg border border-line bg-bg">
            <pre className="overflow-x-auto px-3 py-2.5 leading-5 whitespace-pre-wrap break-words">{children}</pre>
            {copy !== false && (
                <div className="absolute top-1.5 right-1.5 rounded bg-panel opacity-0 transition-opacity group-hover:opacity-100">
                    <Copy text={children} />
                </div>
            )}
        </div>
    );
}

/** A JSON value as a tree whose objects and arrays fold. */
export function JsonView({ value, depth = 0 }: { value: Json | undefined; depth?: number }) {
    const [open, setOpen] = useState(depth < 2);

    if (value === undefined) {
        return <span className="mono text-faint">—</span>;
    }
    if (value === null) {
        return <span className="mono text-faint">null</span>;
    }
    if (typeof value === 'string') {
        return <span className="mono break-all text-ok">"{value}"</span>;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
        return <span className="mono text-warn">{String(value)}</span>;
    }

    const entries: [string, Json][] = Array.isArray(value) ? value.map((item, index) => [String(index), item]) : Object.entries(value);
    const [left, right] = Array.isArray(value) ? ['[', ']'] : ['{', '}'];
    if (entries.length === 0) {
        return (
            <span className="mono text-faint">
                {left}
                {right}
            </span>
        );
    }

    return (
        <span className="mono">
            <button type="button" onClick={() => setOpen(!open)} className="cursor-pointer text-faint hover:text-fg">
                {left}
                {!open && <span className="px-1">… {entries.length}</span>}
                {!open && right}
            </button>
            {open && (
                <>
                    <div className="border-l border-line pl-3.5">
                        {entries.map(([key, item]) => (
                            <div key={key}>
                                {!Array.isArray(value) && <span className="text-info">{key}</span>}
                                {!Array.isArray(value) && <span className="text-faint">: </span>}
                                <JsonView value={item} depth={depth + 1} />
                            </div>
                        ))}
                    </div>
                    <span className="text-faint">{right}</span>
                </>
            )}
        </span>
    );
}

// ---- Toasts ----

interface Toast {
    id: number;
    tone: 'ok' | 'bad';
    message: string;
}

const ToastContext = createContext<(tone: Toast['tone'], message: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
    const [toasts, setToasts] = useState<Toast[]>([]);
    const next = useRef(1);

    const push = useCallback((tone: Toast['tone'], message: string) => {
        const id = next.current++;
        setToasts((current) => [...current, { id, tone, message }]);
        setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 5000);
    }, []);

    return (
        <ToastContext.Provider value={push}>
            {children}
            <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-96 flex-col gap-2">
                {toasts.map((toast) => (
                    <div
                        key={toast.id}
                        className={cx(
                            'pointer-events-auto flex items-start gap-2 rounded-lg border bg-panel px-3 py-2.5 text-xs shadow-xl',
                            toast.tone === 'ok' ? 'border-ok/30' : 'border-bad/40',
                        )}
                    >
                        <Icon name={toast.tone === 'ok' ? 'check' : 'alert'} className={toast.tone === 'ok' ? 'text-ok' : 'text-bad'} />
                        <div className="leading-5">
                            <Prose>{toast.message}</Prose>
                        </div>
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
}

/**
 * Run an action against Studio's API, and say how it went. Returns the function to call and
 * whether a call is under way.
 */
export function useAction(after?: () => void): [(action: () => Promise<{ ok: boolean; message: string }>) => void, boolean] {
    const toast = useContext(ToastContext);
    const [busy, setBusy] = useState(false);

    const run = useCallback(
        (action: () => Promise<{ ok: boolean; message: string }>) => {
            setBusy(true);
            action()
                .then((result) => toast(result.ok ? 'ok' : 'bad', result.message))
                .catch((error: Error) => toast('bad', error.message))
                .finally(() => {
                    setBusy(false);
                    after?.();
                });
        },
        [toast, after],
    );

    return useMemo(() => [run, busy], [run, busy]);
}
