# Studio's demo application

A small Laravel for Rust application with enough going wrong in it to give Studio something to show: a list of posts that runs a query for each post, a slow report, a handler that returns an error and one that panics, a job that fails for good, and three durable workflows.

| Workflow | What it shows |
| --- | --- |
| `users.onboard` | Steps, a sleep, a branch, and an email with a verification link and code |
| `expenses.approve` | A run that waits for a decision, and an email with a signed URL that resumes it |
| `orders.charge` | A step that fails for good while the payment gateway is down, to retry from Studio once it's back |

## Running it

```shell
cp .env.example .env
cargo run -- key:generate
cargo run -- migrate
cargo run                    # the server, in one terminal
cargo run -- queue:work      # a worker, in another
```

Open <http://127.0.0.1:8000> for a menu of things to click, or send them all at once with `./tour.sh`. Then open <http://127.0.0.1:8000/studio>.

The demo keeps its data in `storage/app/database.sqlite`. `cargo run -- migrate:fresh` starts it over.

To run it on PostgreSQL or MySQL instead, point `DATABASE_URL` in `.env` at a database, and add `--features postgres` or `--features mysql` to each `cargo run`.
