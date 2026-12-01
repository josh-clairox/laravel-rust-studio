import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { StudioEvent, Topic } from './types';

type Listener = (event: StudioEvent) => void;

interface Live {
    connected: boolean;
    paused: boolean;
    setPaused: (paused: boolean) => void;
    subscribe: (listener: Listener) => () => void;
}

const LiveContext = createContext<Live>({
    connected: false,
    paused: false,
    setPaused: () => {},
    subscribe: () => () => {},
});

/** Keeps one connection to Studio's event stream open, and hands each record to whoever listens. */
export function LiveProvider({ url, children }: { url: string; children: ReactNode }) {
    const [connected, setConnected] = useState(false);
    const [paused, setPaused] = useState(false);
    const listeners = useRef(new Set<Listener>());

    useEffect(() => {
        if (paused) {
            setConnected(false);
            return;
        }
        // The browser reconnects by itself when the server restarts, as `laravel dev` does on save.
        const source = new EventSource(url);
        source.addEventListener('ready', () => setConnected(true));
        source.addEventListener('studio', (message) => {
            const event = JSON.parse((message as MessageEvent<string>).data) as StudioEvent;
            for (const listener of listeners.current) {
                listener(event);
            }
        });
        source.onerror = () => setConnected(false);

        return () => source.close();
    }, [url, paused]);

    const live = useMemo<Live>(
        () => ({
            connected,
            paused,
            setPaused,
            subscribe: (listener) => {
                listeners.current.add(listener);
                return () => listeners.current.delete(listener);
            },
        }),
        [connected, paused],
    );

    return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}

export function useLive(): Live {
    return useContext(LiveContext);
}

/**
 * A number that changes when records of the given topics arrive, at most twice a second, so a page
 * reloads once for a burst of queries rather than once for each.
 */
export function useLiveVersion(topics: Topic[]): number {
    const { subscribe, connected } = useLive();
    const [version, setVersion] = useState(0);
    const key = topics.join(',');

    useEffect(() => {
        if (key === '') {
            return;
        }
        const wanted = new Set(key.split(','));
        let timer: ReturnType<typeof setTimeout> | undefined;
        const unsubscribe = subscribe((event) => {
            if ((wanted.has(event.type) || event.type === 'cleared') && timer === undefined) {
                timer = setTimeout(() => {
                    timer = undefined;
                    setVersion((current) => current + 1);
                }, 500);
            }
        });

        return () => {
            unsubscribe();
            clearTimeout(timer);
        };
    }, [key, subscribe]);

    // A reconnection means the server restarted, and what's on screen may be from before it.
    useEffect(() => {
        if (connected && key !== '') {
            setVersion((current) => current + 1);
        }
    }, [connected, key]);

    return version;
}
