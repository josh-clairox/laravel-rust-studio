use laravel::prelude::*;
use serde_json::json;

use crate::handlers;

pub fn web(route: &mut Router) {
    route.get("/", handlers::index);

    route.get("/posts", handlers::posts);
    route.get("/posts/eager", handlers::posts_eager);
    route.get("/reports/slow", handlers::slow_report);
    route.get("/cache", handlers::cached);
    route.get("/external", handlers::external);
    route.get("/summary/stream", handlers::stream_summary);

    route.get("/signup", handlers::signup);
    route.get("/verify-email/{user}", handlers::verify_email);

    route.get("/expenses/submit", handlers::submit_expense);
    route.get("/expenses/{expense}/approve", handlers::approve_expense);
    route.get("/expenses/{expense}/reject", handlers::reject_expense);

    route.get("/orders/charge", handlers::charge_order);
    route.get("/gateway/down", handlers::gateway_down);
    route.get("/gateway/up", handlers::gateway_up);

    route.get("/jobs/dispatch", handlers::dispatch_jobs);

    route.get("/boom", handlers::boom);
    route.get("/panic", handlers::panic);
}

pub fn api(route: &mut Router) {
    route.get("/version", async || Json(json!({ "laravel": laravel::VERSION })));
}
