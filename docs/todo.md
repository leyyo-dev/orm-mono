# Todo

The order and the decisions are in leyyo/common-mono's `docs/orm-adapters.md` (2026-11-08).

## `@leyyo/orm-prisma`

- **Metrics:** the queries run on the pool directly, so `sqlMetrics` of `@leyyo/sql` does not see
  them; measure them with Prisma's `$extends` query hook (`inf.8.3`).
- **Other databases:** MySQL / MariaDB (`@prisma/adapter-mariadb`), MSSQL (`@prisma/adapter-mssql`)
  and SQLite (`@prisma/adapter-better-sqlite3`); check for each whether the adapter takes the pool
  of the leyyo SQL driver, else it opens its own.

## Next adapters

1. `@leyyo/orm-mongoose`: the Mongoose `Schema` built from `@Field` (the reader goes into
   `@leyyo/orm`), `loadClass`, a `.schema(...)` callback for hooks and plugins, hand-written
   schemas accepted; shares the `MongoClient` of `@leyyo/document-mongodb` through `setClient`
   when the `mongodb` versions are compatible.
2. `@leyyo/orm-typeorm`: `EntitySchema` built from `@Field`, never the legacy decorators;
   subscribers for listeners; its own pool (TypeORM takes no outside pool).
3. `@leyyo/orm-mikroorm`: one package, the drivers optional peers; `EntitySchema` from `@Field`;
   shares the `pg` Pool through a Kysely `PostgresDialect`, wrapped so `orm.close()` does not end
   it.
