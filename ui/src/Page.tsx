import type { ReactNode } from 'react';

import { Link } from './router';
import { Icon } from './ui';

/** A page's title bar, with its filters or actions on the right, above its content. */
export function Page({
    title,
    subtitle,
    actions,
    back,
    children,
}: {
    title: ReactNode;
    subtitle?: ReactNode;
    actions?: ReactNode;
    back?: { to: string; label: string };
    children: ReactNode;
}) {
    return (
        <div className="flex min-h-full flex-col">
            <header className="sticky top-0 z-10 flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-bg/85 px-6 py-2.5 backdrop-blur">
                <div className="min-w-72 flex-1">
                    {back && (
                        <Link to={back.to} className="mb-0.5 flex items-center gap-1 text-[11px] text-faint hover:text-fg">
                            <Icon name="chevron" size={11} className="rotate-180" />
                            {back.label}
                        </Link>
                    )}
                    <h1 className="truncate text-[15px] leading-5 font-semibold">{title}</h1>
                    {subtitle && <div className="truncate text-xs text-muted">{subtitle}</div>}
                </div>
                {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
            </header>
            <div className="flex-1 p-6">{children}</div>
        </div>
    );
}
