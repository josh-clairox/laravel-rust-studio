#!/usr/bin/env bash
# Sends the demo the requests that give Studio something to show. Run the server and a queue
# worker first:
#
#   cargo run -p studio-demo
#   cargo run -p studio-demo -- queue:work
set -euo pipefail

APP="${1:-http://127.0.0.1:8000}"

visit() {
    printf '%s %s\n' "$(curl -s -o /dev/null -w '%{http_code}' "$APP$1")" "$1"
}

visit /
for _ in 1 2 3; do
    visit /posts/eager
    visit /cache
done
visit /external
visit /summary/stream
visit /posts
visit "/signup?name=Ada+Lovelace&email=ada@example.com"
visit /reports/slow
visit /gateway/down
visit /orders/charge
visit /expenses/submit
visit /jobs/dispatch
visit /boom
visit /posts/eager
visit /panic
visit /posts
visit "/expenses/submit?amount=89900"
visit /cache

echo
echo "Now open $APP/studio, or ask it what's wrong:"
echo "  curl -s \"$APP/studio/api/agent/diagnose?format=markdown\""
