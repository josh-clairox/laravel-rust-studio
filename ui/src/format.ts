import { useEffect, useState } from 'react';

export function duration(ms: number | null | undefined): string {
    if (ms === null || ms === undefined) {
        return '—';
    }
    if (ms < 1) {
        return `${ms.toFixed(2)}ms`;
    }
    if (ms < 100) {
        return `${ms.toFixed(1)}ms`;
    }
    if (ms < 1000) {
        return `${Math.round(ms)}ms`;
    }
    if (ms < 60_000) {
        return `${(ms / 1000).toFixed(2)}s`;
    }
    if (ms < 3_600_000) {
        return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
    }

    return `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m`;
}

export function ago(timestamp: number | string | null | undefined, now: number = Date.now()): string {
    if (timestamp === null || timestamp === undefined) {
        return '—';
    }
    const at = typeof timestamp === 'string' ? Date.parse(timestamp) : timestamp;
    const seconds = Math.round((now - at) / 1000);
    if (seconds < -1) {
        return `in ${duration(-seconds * 1000)}`;
    }
    if (seconds < 2) {
        return 'just now';
    }
    if (seconds < 60) {
        return `${seconds}s ago`;
    }
    if (seconds < 3600) {
        return `${Math.floor(seconds / 60)}m ago`;
    }
    if (seconds < 86_400) {
        return `${Math.floor(seconds / 3600)}h ago`;
    }

    return `${Math.floor(seconds / 86_400)}d ago`;
}

export function clock(timestamp: number | string): string {
    const date = new Date(timestamp);
    const pad = (value: number, length = 2) => String(value).padStart(length, '0');

    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export function dateTime(timestamp: number | string): string {
    return new Date(timestamp).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    });
}

export function count(value: number): string {
    return value.toLocaleString('en-US');
}

/** The current time, updated often enough that "12s ago" stays true. */
export function useNow(interval = 1000): number {
    const [now, setNow] = useState(Date.now);

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), interval);

        return () => clearInterval(timer);
    }, [interval]);

    return now;
}

export function shortType(path: string): string {
    return path.split('::').pop() ?? path;
}

const CLAUSES =
    /\b(select|from|where|and|or|order by|group by|having|limit|offset|inner join|left join|right join|join|on|insert into|values|update|set|delete from|returning|union all|union|with recursive|with)\b/gi;
const BREAK_BEFORE = new Set([
    'from',
    'where',
    'and',
    'or',
    'order by',
    'group by',
    'having',
    'limit',
    'inner join',
    'left join',
    'right join',
    'join',
    'values',
    'set',
    'returning',
    'union',
    'union all',
]);

/** Break a statement at its clauses and upper-case its keywords, so a long query reads at a glance. */
export function formatSql(sql: string): string {
    let depth = 0;
    let out = '';
    let last = 0;
    for (const match of sql.matchAll(CLAUSES)) {
        const before = sql.slice(last, match.index);
        for (const character of before) {
            depth += character === '(' ? 1 : character === ')' ? -1 : 0;
        }
        const keyword = match[0].toLowerCase();
        out += before;
        if (depth === 0 && BREAK_BEFORE.has(keyword) && out.trim() !== '') {
            out = `${out.trimEnd()}\n${keyword === 'and' || keyword === 'or' ? '  ' : ''}`;
        }
        out += keyword.toUpperCase();
        last = match.index + match[0].length;
    }

    return out + sql.slice(last);
}

/** A source location's file and line, apart, as `["src/http/handlers/posts.rs", "12:5"]`. */
export function splitLocation(location: string): [string, string] {
    const match = /^(.*?):(\d+(?::\d+)?)$/.exec(location);

    return match ? [match[1] ?? location, match[2] ?? ''] : [location, ''];
}
