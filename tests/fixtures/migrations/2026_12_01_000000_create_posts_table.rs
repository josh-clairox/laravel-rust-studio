use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("authors", |table| {
            table.id();
            table.string("name");
        })
        .await?;

    tx.schema()
        .create("posts", |table| {
            table.id();
            table.big_integer("author_id");
            table.string("title");
        })
        .await
}
