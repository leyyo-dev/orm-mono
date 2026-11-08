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

## Next adapters

1. `@leyyo/orm-typeorm`: `EntitySchema` built from `@Field`, never the legacy decorators;
   subscribers for listeners; its own pool (TypeORM takes no outside pool).
2. `@leyyo/orm-mikroorm`: one package, the drivers optional peers; `EntitySchema` from `@Field`;
   shares the `pg` Pool through a Kysely `PostgresDialect`, wrapped so `orm.close()` does not end
   it.
