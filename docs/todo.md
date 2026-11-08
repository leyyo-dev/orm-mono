# Todo

The order and the decisions are in leyyo/common-mono's `docs/orm-adapters.md` (2026-11-08).

## `@leyyo/orm-mikroorm`

- **SQL Server metrics** (its pool is MikroORM's own) and **Oracle** (MikroORM's Oracle
  connection sets the session schema itself).

## `@leyyo/orm-drizzle`

- **SQL Server and Oracle** when Drizzle has drivers for them.

## `@leyyo/orm-sequelize`

- **Metrics** (Sequelize's `benchmark` option and `logging` give each query's time) and **other
  databases**.
