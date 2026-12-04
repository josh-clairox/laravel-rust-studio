//! The application the tests run Studio in: a few routes, a job, and two workflows.

use std::cell::RefCell;
use std::sync::Once;
use std::time::Duration;

use laravel::foundation::ApplicationBuilder;
use laravel::http::Streamed;
use laravel::mail::{self, Message};
use laravel::queue::{Queueable, job};
use laravel::testing::prelude::*;
use laravel::workflow::{Run, workflow};
use laravel::{cache, db};
use laravel_rust_studio::{StudioLayer, StudioServiceProvider, StudioStore};
use serde::{Deserialize, Serialize};
use tracing::span::{Attributes, Id, Record};
use tracing_subscriber::Layer;
use tracing_subscriber::layer::{Context, SubscriberExt};
use tracing_subscriber::registry::LookupSpan;

/// The database the tests run against: SQLite in memory, or the one `STUDIO_TEST_DATABASE_URL`
/// names, such as `postgres://postgres@127.0.0.1/studio_test`. Another database needs its
/// driver's feature too, as in `cargo test --features database-postgres`.
fn database() -> (String, String) {
    let url = std::env::var("STUDIO_TEST_DATABASE_URL").unwrap_or_else(|_| "sqlite::memory:".to_owned());
    let connection = match url.split(':').next() {
        Some("postgres" | "postgresql") => "postgres",
        Some("mysql") => "mysql",
        Some("mariadb") => "mariadb",
        _ => "sqlite",
    };

    (connection.to_owned(), url)
}

laravel::db::migrations!(fn fixture_migrations = "tests/fixtures/migrations");

pub fn configure() -> ApplicationBuilder {
    let (connection, url) = database();

    Application::configure()
        .for_testing(env!("CARGO_MANIFEST_DIR"))
        .with_envs([
            ("APP_NAME", "Bookings".to_owned()),
            ("APP_URL", "http://localhost".to_owned()),
            ("DB_CONNECTION", connection),
            ("DATABASE_URL", url),
            ("WORKFLOW_STORE", "database".to_owned()),
        ])
        .with_migrations(fixture_migrations())
        .with_providers(|providers| {
            providers.add(StudioServiceProvider::new());
        })
        .with_routing(|routing, _| {
            routing.web(routes);
        })
        .refresh_database()
}

pub fn create() -> Application {
    configure().create()
}

/// An application that keeps its jobs on the `database` queue until a worker runs them.
pub fn create_with_queue() -> Application {
    configure().with_env("QUEUE_CONNECTION", "database").create()
}

thread_local! {
    /// The layer of the test that runs on this thread.
    static CAPTURING: RefCell<Option<StudioLayer>> = const { RefCell::new(None) };
}

/// Hands each span and log line to the layer of the test it belongs to.
///
/// The process has one subscriber, as an application's has, rather than one for each test:
/// `tracing` caches whether each callsite is enabled for all threads together, and tests that came
/// and went with subscribers of their own would race to fill that cache.
///
/// A span belongs to the test whose thread opened it, and keeps that test's layer with it, because
/// it may close on another thread: SQLx hands a query's span to its SQLite worker thread, and
/// whichever thread drops the span last closes it.
struct PerTest;

/// The layer of the test a span belongs to.
struct OwnedBy(StudioLayer);

impl PerTest {
    fn of_this_thread() -> Option<StudioLayer> {
        CAPTURING.with(|capturing| capturing.borrow().clone())
    }

    fn of_span<S>(id: &Id, ctx: &Context<'_, S>) -> Option<StudioLayer>
    where
        S: tracing::Subscriber + for<'lookup> LookupSpan<'lookup>,
    {
        ctx.span(id)?.extensions().get::<OwnedBy>().map(|owner| owner.0.clone())
    }
}

impl<S> Layer<S> for PerTest
where
    S: tracing::Subscriber + for<'lookup> LookupSpan<'lookup>,
{
    fn on_new_span(&self, attributes: &Attributes<'_>, id: &Id, ctx: Context<'_, S>) {
        let owner = {
            let Some(span) = ctx.span(id) else {
                return;
            };
            // A span opened on a thread that isn't a test's, inside a test's span, belongs to that test...
            let inherited = || span.parent().and_then(|parent| Self::of_span(&parent.id(), &ctx));
            let owner = Self::of_this_thread().or_else(inherited);
            if let Some(layer) = &owner {
                span.extensions_mut().insert(OwnedBy(layer.clone()));
            }
            owner
        };
        if let Some(layer) = owner {
            layer.on_new_span(attributes, id, ctx);
        }
    }

    fn on_record(&self, id: &Id, values: &Record<'_>, ctx: Context<'_, S>) {
        if let Some(layer) = Self::of_span(id, &ctx) {
            layer.on_record(id, values, ctx);
        }
    }

    fn on_event(&self, event: &tracing::Event<'_>, ctx: Context<'_, S>) {
        let of_its_span = ctx.event_span(event).and_then(|span| Self::of_span(&span.id(), &ctx));
        if let Some(layer) = of_its_span.or_else(Self::of_this_thread) {
            layer.on_event(event, ctx);
        }
    }

    fn on_close(&self, id: Id, ctx: Context<'_, S>) {
        if let Some(layer) = Self::of_span(&id, &ctx) {
            layer.on_close(id, ctx);
        }
    }
}

/// Ends a test's capture when it drops.
pub struct Capturing;

impl Drop for Capturing {
    fn drop(&mut self) {
        CAPTURING.with(|capturing| capturing.borrow_mut().take());
    }
}

/// Send the test's spans and log lines to its application's Studio, as `Application::run` does
/// for a whole process. The capture lasts until the guard drops.
pub async fn capture(app: &Application) -> (StudioStore, Capturing) {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        tracing::subscriber::set_global_default(tracing_subscriber::registry().with(PerTest))
            .expect("nothing else installs a subscriber in the tests");
    });

    let store = (*app.resolve::<StudioStore>().await).clone();
    CAPTURING.with(|capturing| capturing.replace(Some(StudioLayer::new(store.clone()))));

    (store, Capturing)
}

fn routes(route: &mut Router) {
    route.get("/posts", posts);
    route.get("/boom", boom);
    route.get("/welcome", welcome);
    route.get("/cached", cached);
    route.get("/authors/import", import_authors);
    route.get("/deploy", deploy);
    route.get("/hello/{name}", async |Params(name): Params<String>| {
        format!("Hello, {name}!")
    });
}

/// Loads each post's author with a query of its own.
async fn posts() -> laravel::Result<Json<Vec<String>>> {
    for (author, name) in [(1, "Taylor"), (2, "Abigail")] {
        db::query!("INSERT INTO authors (id, name) VALUES ({author}, {name})")
            .insert()
            .await?;
        for title in ["First", "Second"] {
            db::query!("INSERT INTO posts (author_id, title) VALUES ({author}, {title})")
                .insert()
                .await?;
        }
    }

    let posts: Vec<(i64, String)> = db::table("posts").select(["author_id", "title"]).get().await?;
    let mut lines = Vec::new();
    for (author_id, title) in posts {
        let author: Option<String> = db::table("authors")
            .filter(db::col("id").eq(author_id))
            .value("name")
            .await?;
        lines.push(format!("{title} by {}", author.unwrap_or_default()));
    }

    Ok(Json(lines))
}

/// Answers at once, then streams its output for a while, as an AI model's reply does.
async fn deploy() -> Streamed {
    Streamed::channel(async |sender| {
        for step in ["Building", "Migrating", "Done"] {
            tokio::time::sleep(Duration::from_millis(100)).await;
            sender.send(format!("{step}\n")).await?;
        }

        Ok(())
    })
}

/// Writes a row and reads it back from one line of code, as creating a model does on MySQL,
/// which can't return the row from its `INSERT`.
macro_rules! create_author {
    ($id:expr, $name:expr) => {{
        db::table("authors")
            .insert(db::values! { id: $id, name: $name })
            .await?;
        let name: Option<String> = db::table("authors").filter(db::col("id").eq($id)).value("name").await?;

        name
    }};
}

async fn import_authors() -> laravel::Result<Json<Vec<String>>> {
    let mut names = Vec::new();
    for (id, name) in [(11, "Jess"), (12, "Mohamed"), (13, "Nuno"), (14, "Joe")] {
        names.extend(create_author!(id, name));
    }

    Ok(Json(names))
}

#[derive(Debug, thiserror::Error)]
#[error("the report couldn't be built")]
pub struct ReportFailed(#[source] std::io::Error);

async fn boom() -> laravel::Result<String> {
    Ok(std::fs::read_to_string("no/such/report.txt").map_err(ReportFailed)?)
}

async fn welcome() -> laravel::Result<&'static str> {
    tracing::info!(user.id = 7, "Sending the welcome email");
    mail::to("taylor@example.com")
        .send(
            Message::new()
                .subject("Welcome aboard")
                .html("<p><a href=\"http://localhost/verify/7?signature=abc&amp;expires=9\">Verify</a></p>")
                .text("Verify your address: http://localhost/verify/7?signature=abc&expires=9\nYour code: 482913\n"),
        )
        .await?;

    Ok("sent")
}

async fn cached() -> laravel::Result<String> {
    let first: i64 = cache::remember("answer", 60.seconds(), async || Ok(42)).await?;
    let second: i64 = cache::remember("answer", 60.seconds(), async || Ok(0)).await?;

    Ok(format!("{first} {second}"))
}

#[derive(Debug, thiserror::Error)]
#[error("the mail server refused the connection")]
pub struct MailServerDown;

/// A job that fails on its only try.
#[derive(Queueable)]
pub struct SendReport {
    pub report_id: i64,
}

#[job(name = "reports.send", tries = 1)]
impl SendReport {
    async fn handle(self) -> laravel::Result<()> {
        Err(laravel::Error::new(500, MailServerDown))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Decision {
    Approved,
    Rejected,
}

/// Records a step, then waits for a decision.
#[derive(Queueable)]
pub struct ApproveExpense {
    pub expense_id: i64,
}

#[workflow(name = "expenses.approve")]
impl ApproveExpense {
    async fn handle(self, run: &Run) -> laravel::Result<String> {
        let total = run
            .step("total the expense", async { Ok(self.expense_id * 100) })
            .await?;
        run.set_attribute("phase", "awaiting approval");

        let decision = run
            .wait_for::<Decision>(format!("expenses.{}.decision", self.expense_id))
            .await?;

        Ok(format!("{decision:?} {total}"))
    }
}

pub const GATEWAY_DOWN: &str = "gateway-down";

#[derive(Debug, thiserror::Error)]
#[error("the gateway is down")]
pub struct GatewayDown;

/// Fails for good while the gateway is down.
#[derive(Queueable)]
pub struct ChargeOrder {
    pub order_id: i64,
}

#[workflow(name = "orders.charge")]
impl ChargeOrder {
    async fn handle(self, run: &Run) -> laravel::Result<String> {
        run.step("reserve stock", async { Ok(true) }).await?;

        run.step("charge the card", async {
            if cache::has(GATEWAY_DOWN).await? {
                return Err(laravel::workflow::fatal(GatewayDown));
            }

            Ok(format!("receipt-{}", self.order_id))
        })
        .await
    }
}
