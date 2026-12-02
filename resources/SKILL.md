---
name: laravel-rust-studio
description: Sees what the running Laravel for Rust application did and acts on it, through Laravel Rust Studio. Use it to find out why a request failed or is slow, read an error with its source line, find N+1 and slow queries, read the mail the application sent and follow its links and codes, inspect, resume, retry, or cancel durable workflow runs, and inspect or retry queued jobs. Use it whenever the application is running and you changed, are debugging, or are verifying its behavior.
---

# Laravel Rust Studio

The application runs [Laravel Rust Studio](https://crates.io/crates/laravel-rust-studio) at `{{studio}}`. Studio captures every request, query, error, log line, email, queued job, and workflow run, from the web server and its queue workers alike. Ask it what happened instead of reading the server's terminal output or querying the database yourself.

Studio answers only while the application is running (`laravel dev`, or `cargo run` with `cargo run -- queue:work` beside it).

## The loop

1. See what's wrong. Each problem names the source line behind it and how to fix it:

   ```sh
   curl -s "{{studio}}/api/agent/diagnose?format=markdown"
   ```

2. Change the code, let the server restart, and send the request you're working on. Then read what that request did, as a tree of its spans with every query, log line, and error:

   ```sh
   curl -s "{{studio}}/api/agent/last-request?format=markdown"
   ```

   `?path=/posts` picks the latest request to a path. Every response also carries an `X-Request-Id` header, and `{{studio}}/api/traces/<that id>` is that exact request.

   Ask what's wrong again, and the problems from before the restart are listed apart, under `Before the server restarted`. The code that runs now hasn't shown them, so they don't count toward the status. A restart moves a problem there whether or not you fixed it, which is why you send the request first.

3. When the request sets off work that finishes later, such as a queued job, a workflow, or an email, wait for it instead of sleeping:

   ```sh
   curl -s "{{studio}}/api/agent/wait?for=mail&contains=taylor@example.com&timeout=20"
   ```

## What to ask

| You want | Call |
| --- | --- |
| The whole picture | `GET {{studio}}/api/agent/summary?format=markdown` |
| Only the problems | `GET {{studio}}/api/agent/diagnose?format=markdown` (`&since=60` keeps those seen in the last 60 seconds, for a change that didn't restart the server) |
| What the last request did | `GET {{studio}}/api/agent/last-request?format=markdown` |
| The last error, with its causes and source line | `GET {{studio}}/api/agent/last-error?format=markdown` |
| The last email or text message, with its links and codes | `GET {{studio}}/api/agent/last-mail?format=markdown` (`&to=` picks a recipient) |
| To wait for a request, job, workflow, error, or message | `GET {{studio}}/api/agent/wait?for=<kind>&contains=<words>&timeout=<seconds>` |
| To wait for a workflow run to finish | `GET {{studio}}/api/agent/wait?for=activity&contains=<run id>+completed&timeout=<seconds>` |
| N+1 queries | `GET {{studio}}/api/queries?duplicates=true` |
| Slow queries | `GET {{studio}}/api/queries?slow=true` |
| Failed requests | `GET {{studio}}/api/traces?kind=request&status=5xx` |
| Workflow runs | `GET {{studio}}/api/workflows?status=waiting` |
| One workflow run's steps, outputs, and waits | `GET {{studio}}/api/workflows/<id>?format=markdown` |
| Queues and failed jobs | `GET {{studio}}/api/queues` |
| Every endpoint | `GET {{studio}}/llms.txt` |

Without `?format=markdown`, every endpoint answers JSON.

## Acting on workflows and jobs

A workflow run that waits on a token (`run.wait_for`) shows the token under `waiting_tokens`. Give it the value it waits for, as the JSON its type decodes from:

```sh
curl -s -X POST "{{studio}}/api/workflows/resume" \
  -H "content-type: application/json" \
  -d '{"token": "expenses.42.decision", "value": "Approved"}'
```

After fixing what made a workflow step or a job fail, run it again rather than starting over:

```sh
curl -s -X POST "{{studio}}/api/workflows/<id>/retry"
curl -s -X POST "{{studio}}/api/queues/failed/<id>/retry"
```

`POST {{studio}}/api/workflows/<id>/cancel` stops a run. `POST {{studio}}/api/clear` forgets the captured telemetry before a fresh attempt, and leaves workflow runs and failed jobs alone.

## Following an email's link

The `log` mailer sends nothing, and Studio keeps what would have been sent. To sign up a user and verify their address:

```sh
curl -s -X POST "$APP/register" -d "email=taylor@example.com" -d "password=secret-password"
curl -s "{{studio}}/api/agent/wait?for=mail&contains=taylor@example.com" | jq -r '.event.data.extracted_urls[0]'
```

`extracted_urls` holds every link in the message, and `extracted_codes` its sign-in and verification codes.

## MCP

The same tools are an MCP server at `{{studio}}/mcp` (Streamable HTTP): `studio_diagnose`, `studio_trace`, `studio_wait`, `studio_mail`, `studio_workflows`, `studio_resume_workflow`, and the rest. If your client has it configured, prefer its tools to `curl`.

## Notes

- Queries show the SQL as sent, the types of their bindings, and the line of the application's code that built them. Bound values are hidden unless the query bound them with `bind_visible`.
- Studio keeps the latest few hundred traces and few thousand queries and log lines. Older ones are gone.
- A trace's `process` says which process captured it: `serve` for the web server, `queue:work` for a worker.
