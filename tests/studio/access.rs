//! Who reaches Studio, and where it's served.

use laravel::foundation::ApplicationBuilder;
use laravel::testing::prelude::*;
use laravel_rust_studio::{StudioServiceProvider, StudioStore};

use crate::app::{configure, create};

#[laravel::test(app = create)]
async fn the_page_loads_the_interface_from_the_embedded_assets(app: Application) {
    app.get("/studio")
        .await
        .assert_ok()
        .assert_see_html("<div id=\"root\"></div>")
        .assert_see("window.__STUDIO__")
        .assert_see("\"appName\":\"Bookings\"")
        .assert_see("/vendor/studio/app.js")
        .assert_see("/vendor/studio/style.css");

    // The interface routes itself, so its deep links serve the page too...
    app.get("/studio/workflows/0199-some-run")
        .await
        .assert_ok()
        .assert_see("window.__STUDIO__");

    app.get("/vendor/studio/app.js").await.assert_ok();
    app.get("/vendor/studio/style.css")
        .await
        .assert_ok()
        .assert_header("content-type", "text/css");
}

#[laravel::test]
async fn studio_is_closed_outside_the_local_and_testing_environments() {
    let app = with_provider(StudioServiceProvider::new)
        .with_env("APP_ENV", "production")
        .create();

    app.get("/studio").await.assert_status(403);
    app.get("/studio/api/overview").await.assert_status(403);
    app.get("/studio/llms.txt").await.assert_status(403);
    app.post("/studio/mcp")
        .json(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
        .await
        .assert_status(403);
}

/// The test application with a provider configured by the test.
fn with_provider(provider: fn() -> StudioServiceProvider) -> ApplicationBuilder {
    Application::configure()
        .for_testing(env!("CARGO_MANIFEST_DIR"))
        .with_envs([("DB_CONNECTION", "sqlite"), ("DATABASE_URL", "sqlite::memory:")])
        .with_providers(move |providers| {
            providers.add(provider());
        })
}

#[laravel::test]
async fn an_authorize_callback_decides_in_every_environment() {
    let provider = || StudioServiceProvider::new().authorize(|request| request.bearer_token() == Some("let-me-in"));

    for environment in ["production", "testing"] {
        let app = with_provider(provider).with_env("APP_ENV", environment).create();

        app.get("/studio/api/system").await.assert_status(403);
        app.get("/studio/api/system").token("wrong").await.assert_status(403);
        app.get("/studio/api/system").token("let-me-in").await.assert_ok();
    }
}

#[laravel::test]
async fn a_closed_studio_captures_nothing() {
    let closed = with_provider(StudioServiceProvider::new)
        .with_env("APP_ENV", "production")
        .with_routing(|routing, _| {
            routing.web(|route| {
                route.get("/boom", async || -> laravel::Result<&'static str> {
                    Err(laravel::Error::msg("it broke"))
                });
            });
        })
        .create();
    closed.get("/boom").await.assert_status(500);
    let store = closed.resolve::<StudioStore>().await;
    assert!(store.list_exceptions(None, 10).is_empty());
    assert_eq!(store.journal_dir(), None);

    // The same application in an environment where Studio answers hears of the error...
    let open = with_provider(StudioServiceProvider::new)
        .with_routing(|routing, _| {
            routing.web(|route| {
                route.get("/boom", async || -> laravel::Result<&'static str> {
                    Err(laravel::Error::msg("it broke"))
                });
            });
        })
        .create();
    open.get("/boom").await.assert_status(500);
    let store = open.resolve::<StudioStore>().await;
    assert_eq!(store.list_exceptions(None, 10).len(), 1);
}

/// Lets a request through only when it names its team.
#[laravel::http::middleware]
async fn require_team(request: Request, next: laravel::http::Next) -> laravel::Result<Response> {
    laravel::abort_unless(request.header("x-team") == Some("platform"), 401)?;

    Ok(next.run(request).await)
}

#[laravel::test]
async fn middleware_runs_on_every_studio_route() {
    let app = with_provider(|| StudioServiceProvider::new().middleware(require_team)).create();

    app.get("/studio").await.assert_status(401);
    app.get("/studio/api/system").await.assert_status(401);
    app.post("/studio/api/clear").await.assert_status(401);

    app.get("/studio").header("x-team", "platform").await.assert_ok();
    app.get("/studio/api/system")
        .header("x-team", "platform")
        .await
        .assert_ok();
    // The API takes no CSRF token, in the `web` group too...
    app.post("/studio/api/clear")
        .header("x-team", "platform")
        .await
        .assert_ok();
}

#[laravel::test]
async fn allow_in_production_opens_studio_without_a_callback() {
    let app = with_provider(StudioServiceProvider::new)
        .with_envs([("APP_ENV", "production"), ("STUDIO_ALLOW_IN_PRODUCTION", "true")])
        .create();

    app.get("/studio/api/system").await.assert_ok();
}

#[laravel::test]
async fn a_disabled_studio_has_no_routes() {
    let app = configure().with_env("STUDIO_ENABLED", "false").create();

    app.get("/studio").await.assert_status(404);
    app.get("/studio/api/overview").await.assert_status(404);
}

#[laravel::test]
async fn studio_moves_with_its_path() {
    let app = configure().with_env("STUDIO_PATH", "/ops/studio/").create();

    app.get("/ops/studio")
        .await
        .assert_ok()
        .assert_see("\"basePath\":\"/ops/studio\"");
    app.get("/ops/studio/api/system")
        .await
        .assert_ok()
        .assert_json_path("studio_path", "/ops/studio");
    app.get("/ops/studio/llms.txt")
        .await
        .assert_ok()
        .assert_see("/ops/studio/api/agent/diagnose");
    app.get("/studio").await.assert_status(404);
}

#[laravel::test(app = create)]
async fn another_sites_page_cant_make_a_browser_change_anything(app: Application) {
    app.post("/studio/api/clear")
        .header("origin", "https://evil.example")
        .await
        .assert_status(403);
    app.post("/studio/api/clear")
        .header("sec-fetch-site", "cross-site")
        .await
        .assert_status(403);

    // The interface's own requests, and `curl`'s, go through...
    app.post("/studio/api/clear")
        .header("origin", "http://localhost")
        .header("sec-fetch-site", "same-origin")
        .await
        .assert_ok();
    app.post("/studio/api/clear").await.assert_ok();
}

#[laravel::test]
async fn studio_answers_only_to_local_host_names() {
    let app = configure()
        .with_envs([
            ("APP_URL", "https://bookings.example"),
            ("STUDIO_ALLOWED_HOSTS", "staging.internal"),
        ])
        .create();

    // A page on another site reaches a local server under that site's own name...
    app.get("/studio/api/system")
        .header("host", "evil.example")
        .await
        .assert_status(403);

    for host in [
        "localhost:8000",
        "127.0.0.1:8000",
        "[::1]:8000",
        "bookings.test",
        "api.bookings.localhost",
        "bookings.example",
        "staging.internal:8443",
    ] {
        app.get("/studio/api/system").header("host", host).await.assert_ok();
    }
}
