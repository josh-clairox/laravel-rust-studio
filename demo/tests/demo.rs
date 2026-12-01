use laravel::testing::prelude::*;

#[laravel::test]
async fn the_menu_renders_and_seeds_the_blog(app: Application) {
    app.get("/").await.assert_ok().assert_see("Studio Demo");

    app.get("/posts/eager")
        .await
        .assert_ok()
        .assert_json_count_at("posts", 10);
}

#[laravel::test]
async fn studio_is_installed(app: Application) {
    app.get("/studio").await.assert_ok().assert_see("window.__STUDIO__");
    app.get("/studio/api/agent/diagnose")
        .await
        .assert_ok()
        .assert_json_path("status", "healthy");
}
