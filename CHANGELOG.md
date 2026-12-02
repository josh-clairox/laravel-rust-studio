# Changelog

## 0.1.1 (2026-12-02)

- Each problem says when it was last seen. The problems from before the server last restarted are listed apart, as `before_restart`, and no longer count toward the status. A change to the code restarts the application, so a report made after a fix says whether the fix held, where it used to repeat what was wrong before it.
- `?since=<seconds>` on `GET /studio/api/agent/diagnose`, and `since` on the `studio_diagnose` tool, keep the problems seen that recently, for a change that restarts nothing.
- `GET /studio/api/agent/wait` answered `500` when its `timeout` or `lookback` was `NaN`, and now takes that as not given.

## 0.1.0 (2026-12-02)

The first release.

- Traces of requests, queued jobs, workflow advances, console commands, and scheduled tasks, with each query's SQL, the types of its bindings, and the line of code that built it.
- Diagnostics: errors and panics, N+1 and slow queries, slow requests, failed outgoing requests, failed and overdue workflow runs, failed jobs, and queues that are paused or can't be reached.
- Durable workflow runs with their steps, outputs, and waits. Runs can be resumed, retried from the step that failed, cancelled, recovered, and pruned.
- Queues with their depths, waiting jobs, failed jobs, and batches. Failed jobs can be retried and deleted, batches cancelled, queues paused and resumed, and workers restarted.
- Previews of the emails and text messages the application sent, with their links and codes pulled out.
- For coding agents: answers in Markdown, a call that waits for something to happen instead of sleeping, an MCP server, and a skill.
- One view of the web server and its queue workers, which survives restarts.
