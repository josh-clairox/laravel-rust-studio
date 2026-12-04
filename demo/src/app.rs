use laravel::Application;
use laravel::foundation::ApplicationBuilder;
use laravel_rust_studio::StudioServiceProvider;

use crate::routes;

laravel::db::migrations!(fn migrations = "database/migrations");

pub fn configure() -> ApplicationBuilder {
    Application::configure()
        .with_migrations(migrations())
        .with_providers(|providers| {
            providers.add(StudioServiceProvider::new());
        })
        .with_routing(|routing, _| {
            routing.web(routes::web).api(routes::api).health("/up");
        })
}

pub fn create() -> Application {
    configure().create()
}
