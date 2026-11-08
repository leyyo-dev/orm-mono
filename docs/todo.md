# Todo

The order and the decisions are in leyyo/common-mono's `docs/orm-adapters.md` (2026-11-08).

## `@leyyo/orm-prisma`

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

## `@leyyo/orm-mikroorm`

- **Metrics** and **other databases** (MySQL, SQLite: a Kysely dialect over the leyyo driver's pool).

## `@leyyo/orm-drizzle`

- **Tables from `@Field`:** a builder of `pgTable`s from DTO classes, for those who want one class;
  Drizzle's typed schema stays the main way.
- **Other databases:** MySQL and SQLite through their leyyo drivers.

## `@leyyo/orm-sequelize`

- **Metrics** (Sequelize's `benchmark` option and `logging` give each query's time) and **other
  databases**.

## Next adapters

- Kysely goes into leyyo/sql-mono, next to `@leyyo/sql-knex`.
