import { useCallback, useEffect, useRef, useState } from 'react';

import { useLiveVersion } from './live';
import type { ActionResult, Boot, Topic } from './types';

declare global {
    interface Window {
        __STUDIO__: Boot;
    }
}

export const boot: Boot = window.__STUDIO__;

export function apiUrl(path: string): string {
    return `${boot.basePath}/api${path}`;
}

async function read<T>(response: Response): Promise<T> {
    if (!response.ok) {
        const body = await response.text();
        let message = `${response.status} ${response.statusText}`;
        try {
            message = (JSON.parse(body) as { message?: string }).message ?? message;
        } catch {
            // The error page isn't JSON, and the status says enough.
        }
        throw new Error(message);
    }

    return (await response.json()) as T;
}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return read<T>(await fetch(apiUrl(path), { headers: { accept: 'application/json' }, signal }));
}

export async function send(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<ActionResult> {
    return read<ActionResult>(
        await fetch(apiUrl(path), {
            method,
            headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            body: body === undefined ? undefined : JSON.stringify(body),
        }),
    );
}

export interface Loaded<T> {
    data: T | undefined;
    error: string | undefined;
    loading: boolean;
    reload: () => void;
}

/**
 * Load `path`, and load it again when a record of one of `topics` arrives on the live stream, or
 * every `poll` milliseconds for state the stream doesn't carry, such as a delayed job coming due.
 * The last answer stays on screen while the next one loads.
 */
export function useApi<T>(path: string | null, options: { topics?: Topic[]; poll?: number } = {}): Loaded<T> {
    const [state, setState] = useState<{ path: string | null; data?: T; error?: string }>({ path: null });
    const [loading, setLoading] = useState(path !== null);
    const [manual, setManual] = useState(0);
    const version = useLiveVersion(options.topics ?? []);
    const latest = useRef(0);

    useEffect(() => {
        if (path === null) {
            return;
        }
        const request = ++latest.current;
        const controller = new AbortController();
        setLoading(true);
        get<T>(path, controller.signal)
            .then((data) => {
                if (request === latest.current) {
                    setState({ path, data });
                }
            })
            .catch((error: Error) => {
                if (request === latest.current && error.name !== 'AbortError') {
                    setState((previous) => ({ path, data: previous.path === path ? previous.data : undefined, error: error.message }));
                }
            })
            .finally(() => {
                if (request === latest.current) {
                    setLoading(false);
                }
            });

        return () => controller.abort();
    }, [path, version, manual]);

    useEffect(() => {
        if (!options.poll || path === null) {
            return;
        }
        const timer = setInterval(() => {
            if (!document.hidden) {
                setManual((count) => count + 1);
            }
        }, options.poll);

        return () => clearInterval(timer);
    }, [options.poll, path]);

    const reload = useCallback(() => setManual((count) => count + 1), []);
    const current = state.path === path;

    return { data: current ? state.data : undefined, error: current ? state.error : undefined, loading, reload };
}

export function query(parameters: Record<string, string | number | boolean | undefined | null>): string {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(parameters)) {
        if (value !== undefined && value !== null && value !== '' && value !== false) {
            search.set(name, String(value));
        }
    }
    const text = search.toString();

    return text ? `?${text}` : '';
}
