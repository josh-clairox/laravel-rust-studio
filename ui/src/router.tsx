import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

import { boot } from './api';

const CHANGED = 'studio:navigate';

/** The page's path under Studio's own, such as `/workflows/0199…` for `/studio/workflows/0199…`. */
function current(): string {
    const path = window.location.pathname.slice(boot.basePath.length) || '/';

    return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

export function href(path: string): string {
    return `${boot.basePath}${path === '/' ? '' : path}`;
}

export function navigate(path: string, options: { replace?: boolean } = {}) {
    const url = href(path);
    if (options.replace) {
        window.history.replaceState(null, '', url);
    } else {
        window.history.pushState(null, '', url);
    }
    window.dispatchEvent(new Event(CHANGED));
}

export function useLocation(): { path: string; search: URLSearchParams } {
    const read = () => `${current()}${window.location.search}`;
    const [location, setLocation] = useState(read);

    useEffect(() => {
        const update = () => setLocation(read());
        window.addEventListener('popstate', update);
        window.addEventListener(CHANGED, update);

        return () => {
            window.removeEventListener('popstate', update);
            window.removeEventListener(CHANGED, update);
        };
    }, []);

    const [path = '/', search = ''] = location.split('?');

    return { path, search: new URLSearchParams(search) };
}

/** Keep a filter in the URL's query string, so a filtered page can be linked to and reloaded. */
export function useSearchParam(name: string): [string, (value: string) => void] {
    const { path, search } = useLocation();
    const value = search.get(name) ?? '';

    const set = (next: string) => {
        const updated = new URLSearchParams(window.location.search);
        if (next === '') {
            updated.delete(name);
        } else {
            updated.set(name, next);
        }
        const text = updated.toString();
        navigate(`${path}${text ? `?${text}` : ''}`, { replace: true });
    };

    return [value, set];
}

export function Link({ to, onClick, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
    const follow = (event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        // A modified click opens a tab, which the browser does best itself.
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
            return;
        }
        event.preventDefault();
        navigate(to);
    };

    return <a href={href(to)} onClick={follow} {...rest} />;
}
