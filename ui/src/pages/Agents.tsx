import { useEffect, useState } from 'react';

import { boot } from '../api';
import { Page } from '../Page';
import { Badge, Card, CardHeader, CodeBlock, Copy, Prose, Segmented } from '../ui';

interface Tool {
    name: string;
    description: string;
    annotations?: { readOnlyHint?: boolean };
}

type Client = 'claude' | 'cursor' | 'vscode' | 'other';

export function Agents() {
    const studio = `${window.location.origin}${boot.basePath}`;
    const mcp = `${studio}/mcp`;
    const [client, setClient] = useState<Client>('claude');
    const [tools, setTools] = useState<Tool[]>([]);

    useEffect(() => {
        if (!boot.mcpEnabled) {
            return;
        }
        fetch(mcp, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        })
            .then((response) => response.json())
            .then((answer: { result?: { tools?: Tool[] } }) => setTools(answer.result?.tools ?? []))
            .catch(() => setTools([]));
    }, [mcp]);

    const setup: Record<Client, { where: string; code: string }> = {
        claude: {
            where: 'Run this in the project.',
            code: `claude mcp add --transport http laravel-studio ${mcp}`,
        },
        cursor: {
            where: 'Put this in .cursor/mcp.json.',
            code: JSON.stringify({ mcpServers: { 'laravel-studio': { url: mcp } } }, null, 2),
        },
        vscode: {
            where: 'Put this in .vscode/mcp.json.',
            code: JSON.stringify({ servers: { 'laravel-studio': { type: 'http', url: mcp } } }, null, 2),
        },
        other: {
            where: 'Any client that speaks MCP over Streamable HTTP connects to this URL. It needs no token while Studio is local.',
            code: mcp,
        },
    };

    return (
        <Page
            title="Agents"
            subtitle="Studio answers a coding agent as readily as it answers you: what failed, on which line, and what the application did after the last change"
        >
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <div className="space-y-4">
                    <Card>
                        <CardHeader
                            title="The skill"
                            hint="Teaches an agent when to ask Studio, and what to ask. It needs nothing but curl."
                        />
                        <div className="space-y-3 px-4 py-3 text-xs leading-5 text-muted">
                            <p>
                                Write the skill into the project's <code className="text-fg">.agents/skills</code> directory, where new Laravel
                                applications keep theirs:
                            </p>
                            <CodeBlock>laravel studio:skill</CodeBlock>
                            <p>
                                Or point an agent at it directly. It's served at{' '}
                                <a href={`${studio}/skill.md`} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                                    {boot.basePath}/skill.md
                                </a>
                                , and every endpoint is listed at{' '}
                                <a href={`${studio}/llms.txt`} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                                    {boot.basePath}/llms.txt
                                </a>
                                .
                            </p>
                        </div>
                    </Card>

                    <Card>
                        <CardHeader title="The MCP server" hint="The same tools, for clients that speak the Model Context Protocol">
                            {boot.mcpEnabled ? <Badge tone="ok">on</Badge> : <Badge tone="warn">off</Badge>}
                        </CardHeader>
                        {boot.mcpEnabled ? (
                            <div className="space-y-3 px-4 py-3">
                                <Segmented
                                    value={client}
                                    onChange={setClient}
                                    options={[
                                        { value: 'claude', label: 'Claude Code' },
                                        { value: 'cursor', label: 'Cursor' },
                                        { value: 'vscode', label: 'VS Code' },
                                        { value: 'other', label: 'Other' },
                                    ]}
                                />
                                <div className="text-xs text-muted">{setup[client].where}</div>
                                <CodeBlock>{setup[client].code}</CodeBlock>
                            </div>
                        ) : (
                            <div className="px-4 py-3 text-xs text-muted">
                                Set <code className="text-fg">STUDIO_MCP_ENABLED=true</code> to turn it on.
                            </div>
                        )}
                    </Card>

                    <Card>
                        <CardHeader title="What an agent's loop looks like" hint="Each call answers compact Markdown, with the source line of each problem" />
                        <div className="space-y-3 px-4 py-3 text-xs leading-5 text-muted">
                            <p>See what's wrong, and where:</p>
                            <CodeBlock>{`curl -s "${studio}/api/agent/diagnose?format=markdown"`}</CodeBlock>
                            <p>Change the code, send the request again, and read what that request did:</p>
                            <CodeBlock>{`curl -s "${studio}/api/agent/last-request?format=markdown"`}</CodeBlock>
                            <p>Wait for the job, the workflow, or the email it set off, instead of sleeping:</p>
                            <CodeBlock>{`curl -s "${studio}/api/agent/wait?for=mail&contains=taylor@example.com&timeout=20"`}</CodeBlock>
                        </div>
                    </Card>
                </div>

                <Card className="self-start overflow-hidden">
                    <CardHeader title="Tools" hint="What the MCP server offers. The skill reaches the same through the HTTP API." />
                    {tools.length === 0 ? (
                        <div className="px-4 py-3 text-xs text-faint">{boot.mcpEnabled ? 'Loading…' : 'The MCP server is off.'}</div>
                    ) : (
                        <div className="divide-y divide-line">
                            {tools.map((tool) => (
                                <div key={tool.name} className="px-4 py-2.5">
                                    <div className="flex items-center gap-2">
                                        <span className="mono text-[12.5px] font-semibold">{tool.name}</span>
                                        {tool.annotations?.readOnlyHint === false && <Badge tone="warn">acts</Badge>}
                                        <span className="flex-1" />
                                        <Copy text={tool.name} />
                                    </div>
                                    <div className="mt-0.5 text-xs leading-5 text-muted">
                                        <Prose>{tool.description}</Prose>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </Card>
            </div>
        </Page>
    );
}
