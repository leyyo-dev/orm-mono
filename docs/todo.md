# Todo

The order and the decisions are in leyyo/common-mono's `docs/orm-adapters.md` (2026-11-08).

## `@leyyo/orm-prisma`

- **Pairs and search:** Prisma's models are not DTO classes, so `@InPair` and `@InSearch` do not
  reach them; give them per model in the setup (`.listing('note', { pair: { name: 'title' },
search: { title: 'text' } })`) and index from the `$extends` query hook.

- **Other databases:** MySQL / MariaDB (`@prisma/adapter-mariadb`), MSSQL (`@prisma/adapter-mssql`)
  and SQLite (`@prisma/adapter-better-sqlite3`); check for each whether the adapter takes the pool
  of the leyyo SQL driver, else it opens its own.

## `@leyyo/orm-mongoose`

- **Metrics:** count and time the operations (a plugin of `pre` / `post` query and document
  hooks on every schema), `mongoose_operations_total` and `mongoose_operation_duration_seconds`.
- **Indexes in embedded classes:** `@Index` on a field of an embedded DTO class is not read yet.

## `@leyyo/orm-typeorm`

- **Metrics:** count and time the queries (a TypeORM logger or a subscriber),
  `typeorm_queries_total` and `typeorm_query_duration_seconds`.
- **Other databases:** MySQL, MSSQL, Oracle and SQLite, mapped from the options of their leyyo SQL
  drivers; the column types of `@Field` per database.

## Next adapters

- `@leyyo/orm-drizzle`: Drizzle on the `pg` Pool of `@leyyo/sql-postgres` (`drizzle(pool)`), its
  schema from `@Field` or written by hand.
- `@leyyo/orm-sequelize`: Sequelize's `define()` built from `@Field`; never `sequelize-typescript`.
- Kysely goes into leyyo/sql-mono, next to `@leyyo/sql-knex`.

1. `@leyyo/orm-mikroorm`: one package, the drivers optional peers; `EntitySchema` from `@Field`;
   shares the `pg` Pool through a Kysely `PostgresDialect`, wrapped so `orm.close()` does not end
   it.
