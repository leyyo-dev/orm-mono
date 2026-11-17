# Todo

The order and the decisions are in leyyo/common-mono's `docs/orm-adapters.md` (2026-11-08).

## `@leyyo/orm-mikroorm`

- [1][low] **SQL Server metrics** (its pool is MikroORM's own) and **Oracle** (MikroORM's Oracle
  connection sets the session schema itself).

## `@leyyo/orm-drizzle`

- [2][np] **SQL Server and Oracle** when Drizzle has drivers for them.

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [3][mid] The READMEs of `workspaces/typeorm`, `mongoose` and `drizzle` still write
  `@Field('text')` / `@Field('integer')`.
