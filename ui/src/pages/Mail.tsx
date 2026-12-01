import { useState } from 'react';

import { query, useApi } from '../api';
import { ago, dateTime, useNow } from '../format';
import { Page } from '../Page';
import { Link, useSearchParam } from '../router';
import type { Mail } from '../types';
import { Badge, Card, Copy, Empty, ErrorNote, Field, Icon, SearchInput, Segmented, Tabs, cx, useFresh } from '../ui';

export function MailPage() {
    const [kind, setKind] = useSearchParam('kind');
    const [search, setSearch] = useSearchParam('search');
    const [selected, setSelected] = useSearchParam('id');
    const mails = useApi<{ mails: Mail[] }>(`/mail${query({ kind, search })}`, { topics: ['mail'] });
    const list = mails.data?.mails ?? [];
    const current = list.find((mail) => String(mail.id) === selected) ?? list[0];
    const now = useNow();
    const fresh = useFresh(mails.data?.mails.map((mail) => mail.id));

    return (
        <Page
            title="Mail"
            subtitle="The emails and text messages the application sent, kept here by the log mailer"
            actions={
                <>
                    <Segmented
                        value={kind}
                        onChange={setKind}
                        options={[
                            { value: '', label: 'All' },
                            { value: 'mail', label: 'Email' },
                            { value: 'sms', label: 'SMS' },
                        ]}
                    />
                    <SearchInput value={search} onChange={setSearch} placeholder="Recipient, subject, or text" />
                </>
            }
        >
            {mails.error && <ErrorNote message={mails.error} />}
            {mails.data && list.length === 0 && (
                <Card>
                    <Empty title={search || kind ? 'No messages match' : 'No mail yet'} icon="mail">
                        Emails and text messages show here as the application sends them, with their links and codes pulled out. With{' '}
                        <code>MAIL_MAILER=log</code>, the default, Studio also shows each email's body.
                    </Empty>
                </Card>
            )}
            {list.length > 0 && current && (
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
                    <Card className="self-start overflow-hidden">
                        <div className="divide-y divide-line">
                            {list.map((mail) => (
                                <button
                                    key={mail.id}
                                    type="button"
                                    onClick={() => setSelected(String(mail.id))}
                                    className={cx(
                                        'block w-full cursor-pointer px-4 py-2.5 text-left',
                                        mail.id === current.id ? 'bg-accent/10' : 'hover:bg-hover',
                                        fresh(mail.id),
                                    )}
                                >
                                    <div className="flex items-center gap-2">
                                        <Icon name={mail.kind === 'sms' ? 'send' : 'mail'} size={13} className="text-faint" />
                                        <span className="truncate text-[13px] font-medium">{mail.subject ?? mail.text ?? '(no subject)'}</span>
                                        <span className="flex-1" />
                                        {mail.is_error && <Badge tone="bad">failed</Badge>}
                                        <span className="shrink-0 text-[11px] text-faint tabular-nums">{ago(mail.timestamp_ms, now)}</span>
                                    </div>
                                    <div className="truncate pl-[21px] text-xs text-muted">to {mail.to ?? '?'}</div>
                                </button>
                            ))}
                        </div>
                    </Card>
                    <Message key={current.id} mail={current} />
                </div>
            )}
        </Page>
    );
}

function Message({ mail }: { mail: Mail }) {
    const [tab, setTab] = useState<'html' | 'text'>(mail.html ? 'html' : 'text');

    return (
        <Card className="self-start overflow-hidden">
            <div className="border-b border-line px-4 py-3">
                <div className="text-[15px] font-semibold">{mail.subject ?? (mail.kind === 'sms' ? 'Text message' : '(no subject)')}</div>
                <div className="mt-2">
                    {mail.from && <Field label="From">{mail.from}</Field>}
                    <Field label="To">{mail.to ?? '?'}</Field>
                    {mail.cc && <Field label="Cc">{mail.cc}</Field>}
                    {mail.bcc && <Field label="Bcc">{mail.bcc}</Field>}
                    <Field label="Sent">
                        {dateTime(mail.timestamp_ms)}
                        <span className="ml-2 text-faint">
                            through {mail.mailer ?? '?'}
                            {mail.transport && mail.transport !== mail.mailer ? ` (${mail.transport})` : ''}
                        </span>
                    </Field>
                    {mail.attachments > 0 && <Field label="Attachments">{mail.attachments}</Field>}
                    {mail.error && (
                        <Field label="Error">
                            <span className="text-bad">{mail.error}</span>
                        </Field>
                    )}
                    {mail.trace_id && (
                        <Field label="Trace">
                            <Link to={`/traces/${encodeURIComponent(mail.trace_id)}`} className="text-accent hover:underline">
                                See what sent it →
                            </Link>
                        </Field>
                    )}
                </div>
            </div>

            {(mail.extracted_codes.length > 0 || mail.extracted_urls.length > 0) && (
                <div className="space-y-2 border-b border-line bg-bg/50 px-4 py-3">
                    {mail.extracted_codes.map((code) => (
                        <div key={code} className="flex items-center gap-2">
                            <Badge tone="accent">code</Badge>
                            <span className="mono text-base font-semibold tracking-widest">{code}</span>
                            <Copy text={code} />
                        </div>
                    ))}
                    {mail.extracted_urls.map((url) => (
                        <div key={url} className="flex items-center gap-2">
                            <Badge tone="info">link</Badge>
                            <a href={url} target="_blank" rel="noreferrer" className="mono min-w-0 flex-1 truncate text-info hover:underline">
                                {url}
                            </a>
                            <Copy text={url} />
                        </div>
                    ))}
                </div>
            )}

            {mail.html && mail.text && (
                <Tabs
                    value={tab}
                    onChange={setTab}
                    tabs={[
                        { value: 'html', label: 'HTML' },
                        { value: 'text', label: 'Plain text' },
                    ]}
                />
            )}
            {tab === 'html' && mail.html ? (
                // The sandbox runs none of the email's scripts, and its links open outside Studio.
                <iframe
                    title="The email's HTML"
                    sandbox="allow-popups allow-popups-to-escape-sandbox"
                    srcDoc={`<base target="_blank">${mail.html}`}
                    className="h-[520px] w-full bg-white"
                />
            ) : mail.text ? (
                <pre className="px-4 py-3 leading-5 whitespace-pre-wrap break-words">{mail.text}</pre>
            ) : (
                <Empty title="Studio didn't see this message's body" icon="mail">
                    A real mailer sends an email without logging it, so only the <code>log</code> mailer's emails show their bodies.
                </Empty>
            )}
        </Card>
    );
}
