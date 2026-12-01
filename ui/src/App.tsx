import { useState } from 'react';

import { boot, send, useApi } from './api';
import { useLive } from './live';
import { Agents } from './pages/Agents';
import { Exceptions } from './pages/Exceptions';
import { Logs } from './pages/Logs';
import { MailPage } from './pages/Mail';
import { OverviewPage } from './pages/Overview';
import { Queries } from './pages/Queries';
import { QueuesPage } from './pages/Queues';
import { TraceDetail, Traces } from './pages/Traces';
import { WorkflowDetail, Workflows } from './pages/Workflows';
import { Page } from './Page';
import { Link, useLocation } from './router';
import type { Overview } from './types';
import { ConfirmButton, Dot, Empty, Icon, cx, useAction, type IconName, type Tone } from './ui';

interface NavItem {
    to: string;
    label: string;
    icon: IconName;
    badge?: { count: number; tone: Tone };
}

export function App() {
    const { path } = useLocation();
    const overview = useApi<Overview>('/overview', { topics: ['trace', 'exception', 'workflow', 'job', 'mail'], poll: 10_000 });
    const data = overview.data;
    const workflows = data?.workflow_counts ?? {};

    const sections: { title?: string; items: NavItem[] }[] = [
        {
            items: [
                {
                    to: '/',
                    label: 'Overview',
                    icon: 'overview',
                    badge: badge(data?.diagnostics.issue_count, data?.diagnostics.critical_count ? 'bad' : 'warn'),
                },
            ],
        },
        {
            title: 'Telemetry',
            items: [
                { to: '/traces', label: 'Traces', icon: 'requests' },
                { to: '/queries', label: 'Queries', icon: 'database', badge: badge(data?.slow_queries, 'warn') },
                { to: '/exceptions', label: 'Exceptions', icon: 'alert', badge: badge(data?.total_exceptions, 'bad') },
                { to: '/logs', label: 'Logs', icon: 'logs' },
                { to: '/mail', label: 'Mail', icon: 'mail', badge: badge(data?.total_mails, 'neutral') },
            ],
        },
        {
            title: 'Background work',
            items: [
                {
                    to: '/workflows',
                    label: 'Workflows',
                    icon: 'workflow',
                    badge: badge(workflows.failed, 'bad') ?? badge(workflows.waiting, 'info'),
                },
                {
                    to: '/queues',
                    label: 'Queues',
                    icon: 'queue',
                    badge: badge(data?.failed_jobs_count, 'bad') ?? badge(data?.pending_jobs_count, 'neutral'),
                },
            ],
        },
        { title: 'Connect', items: [{ to: '/agents', label: 'Agents', icon: 'agent' }] },
    ];

    return (
        <div className="flex h-full">
            <aside className="flex w-56 shrink-0 flex-col border-r border-line bg-panel">
                <Link to="/" className="flex items-center gap-2.5 px-4 pt-4 pb-3">
                    <span className="flex size-7 items-center justify-center rounded-lg bg-accent text-white shadow-sm">
                        <Icon name="bolt" size={15} />
                    </span>
                    <span className="min-w-0">
                        <span className="block text-[13px] leading-4 font-semibold">Studio</span>
                        <span className="block truncate text-[11px] leading-4 text-faint">
                            {boot.appName} · {boot.appEnv}
                        </span>
                    </span>
                </Link>

                <nav className="flex-1 overflow-y-auto px-2 pb-2">
                    {sections.map((section, index) => (
                        <div key={index} className="mt-3 first:mt-1">
                            {section.title && (
                                <div className="px-2 pb-1 text-[10px] font-semibold tracking-wider text-faint uppercase">{section.title}</div>
                            )}
                            {section.items.map((item) => (
                                <NavLink key={item.to} item={item} active={item.to === '/' ? path === '/' : path.startsWith(item.to)} />
                            ))}
                        </div>
                    ))}
                </nav>

                <Footer onCleared={overview.reload} />
            </aside>

            <main className="min-w-0 flex-1 overflow-y-auto">
                <Route path={path} overview={overview.data} />
            </main>
        </div>
    );
}

function badge(count: number | undefined, tone: Tone): NavItem['badge'] {
    return count ? { count, tone } : undefined;
}

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
    const tones: Record<string, string> = {
        bad: 'bg-bad/15 text-bad',
        warn: 'bg-warn/15 text-warn',
        info: 'bg-info/15 text-info',
        neutral: 'bg-raised text-muted',
    };

    return (
        <Link
            to={item.to}
            className={cx(
                'flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors',
                active ? 'bg-raised font-medium text-fg' : 'text-muted hover:bg-hover hover:text-fg',
            )}
        >
            <Icon name={item.icon} className={active ? 'text-accent' : undefined} />
            <span className="flex-1">{item.label}</span>
            {item.badge && (
                <span className={cx('rounded px-1.5 text-[10px] leading-4 font-semibold tabular-nums', tones[item.badge.tone] ?? tones.neutral)}>
                    {item.badge.count > 999 ? '999+' : item.badge.count}
                </span>
            )}
        </Link>
    );
}

function Footer({ onCleared }: { onCleared: () => void }) {
    const live = useLive();
    const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'dark');
    const [run, busy] = useAction(onCleared);

    const toggleTheme = () => {
        const next = theme === 'light' ? 'dark' : 'light';
        document.documentElement.dataset.theme = next;
        localStorage.setItem('studio:theme', next);
        setTheme(next);
    };

    return (
        <div className="border-t border-line p-2">
            <button
                type="button"
                onClick={() => live.setPaused(!live.paused)}
                title={live.paused ? 'Resume live updates' : 'Pause live updates'}
                className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-xs text-muted hover:bg-hover hover:text-fg"
            >
                <span className="flex w-[15px] justify-center">
                    <Dot tone={live.paused ? 'neutral' : live.connected ? 'ok' : 'warn'} pulse={live.connected} />
                </span>
                <span className="flex-1 text-left">{live.paused ? 'Paused' : live.connected ? 'Live' : 'Reconnecting…'}</span>
                <Icon name={live.paused ? 'play' : 'pause'} size={12} className="text-faint" />
            </button>
            <div className="mt-1 flex items-center gap-1">
                <ConfirmButton
                    variant="ghost"
                    icon="trash"
                    busy={busy}
                    confirm="Clear telemetry?"
                    className="flex-1 justify-start"
                    onConfirm={() => run(() => send('POST', '/clear'))}
                >
                    Clear
                </ConfirmButton>
                <button
                    type="button"
                    onClick={toggleTheme}
                    title="Switch theme"
                    className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
                >
                    <Icon name={theme === 'light' ? 'moon' : 'sun'} />
                </button>
            </div>
            <div className="px-2 pt-1 text-[10px] text-faint">laravel-rust-studio {boot.version}</div>
        </div>
    );
}

function Route({ path, overview }: { path: string; overview: Overview | undefined }) {
    const [, section, id] = path.split('/');

    switch (section ?? '') {
        case '':
            return <OverviewPage overview={overview} />;
        case 'traces':
            return id ? <TraceDetail id={decodeURIComponent(id)} /> : <Traces />;
        case 'queries':
            return <Queries />;
        case 'exceptions':
            return <Exceptions />;
        case 'logs':
            return <Logs />;
        case 'mail':
            return <MailPage />;
        case 'workflows':
            return id ? <WorkflowDetail id={decodeURIComponent(id)} /> : <Workflows />;
        case 'queues':
            return <QueuesPage />;
        case 'agents':
            return <Agents />;
        default:
            return (
                <Page title="Not found">
                    <Empty title="Studio has no such page">
                        <Link to="/" className="text-accent hover:underline">
                            Back to the overview
                        </Link>
                    </Empty>
                </Page>
            );
    }
}
