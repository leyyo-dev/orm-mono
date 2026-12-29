<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░█████████████
░██    ░██░███    ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
 ░███████ ░██     ░██   ░██   ░██

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Adapters that connect Prisma, TypeORM, and other ORMs to Leyyo._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/orm-mono

Thin adapters for outside ORMs of the Leyyo platform for Node.js, so a project keeps its ORM when
it moves to Leyyo: Prisma, Mongoose, TypeORM (through `EntitySchema`), MikroORM, Drizzle and Sequelize. Lookups and search (an engine of `@leyyo/search`) are offered on every adapter (Prisma's through its setup). They
stay thin; Leyyo's own data layer is leyyo/sql-mono, leyyo/document-mono and leyyo/entity-mono.
The design and its decisions are in leyyo/common-mono's `docs/orm-adapters.md`.

| Workspace                                                                         | Package                                                                      | What it is                                                              |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [base](https://github.com/leyyo-dev/orm-mono/tree/main/workspaces/base)           | [`@leyyo/orm`](https://www.npmjs.com/package/@leyyo/orm)                     | the named pool and the setup base the adapters share                    |
| [prisma](https://github.com/leyyo-dev/orm-mono/tree/main/workspaces/prisma)       | [`@leyyo/orm-prisma`](https://www.npmjs.com/package/@leyyo/orm-prisma)       | Prisma on a connection of `@leyyo/sql-postgres`, shared                 |
| [typeorm](https://github.com/leyyo-dev/orm-mono/tree/main/workspaces/typeorm)     | [`@leyyo/orm-typeorm`](https://www.npmjs.com/package/@leyyo/orm-typeorm)     | TypeORM through `EntitySchema` built from `@Field`                      |
| [drizzle](https://github.com/leyyo-dev/orm-mono/tree/main/workspaces/drizzle)     | [`@leyyo/orm-drizzle`](https://www.npmjs.com/package/@leyyo/orm-drizzle)     | Drizzle with its own schema, on a shared pg pool                        |
| [mikroorm](https://github.com/leyyo-dev/orm-mono/tree/main/workspaces/mikroorm)   | [`@leyyo/orm-mikroorm`](https://www.npmjs.com/package/@leyyo/orm-mikroorm)   | MikroORM through `EntitySchema`, on a shared pg pool                    |
| [sequelize](https://github.com/leyyo-dev/orm-mono/tree/main/workspaces/sequelize) | [`@leyyo/orm-sequelize`](https://www.npmjs.com/package/@leyyo/orm-sequelize) | Sequelize models defined from `@Field`                                  |
| [mongoose](https://github.com/leyyo-dev/orm-mono/tree/main/workspaces/mongoose)   | [`@leyyo/orm-mongoose`](https://www.npmjs.com/package/@leyyo/orm-mongoose)   | Mongoose on a store of `@leyyo/document-mongodb`, schemas from `@Field` |

## Transactions of the leyyo connection

Which adapter runs inside an open transaction of the leyyo connection it shares (`@Transactional`
of `@leyyo/sql`, `database.transaction(...)`), so its statements commit and roll back with it:

| Adapter   | Joins                         | Does not                                       |
| --------- | ----------------------------- | ---------------------------------------------- |
| drizzle   | `postgres`, `mysql`, `sqlite` |                                                |
| prisma    | `postgres`                    | `mysql`, `mssql`, `sqlite` (a pool of its own) |
| mikroorm  | `postgres`, `mysql`, `sqlite` | `mssql`, `oracle` (a pool of its own)          |
| typeorm   |                               | every type (a pool of its own)                 |
| sequelize |                               | every type (a pool of its own)                 |

An adapter that does not join commits on its own, also when the transaction rolls back: keep the
writes that belong together on one side, in the ORM's own transaction or on the leyyo connection.
The query builders of leyyo/sql-mono (`@leyyo/sql-knex`, `@leyyo/sql-kysely`) join on their types.

Each workspace versions on its own. The later adapters and steps are in `docs/todo.md` of leyyo/common-mono.

## Commands

| Command                    | What it does                                                           |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run check`            | types, lint, format, unused code (knip) and tests                      |
| `npm run fix`              | formats and fixes what lint can                                        |
| `npm run build`            | builds every workspace into its `dist/`                                |
| `npm test`                 | runs the tests of every workspace                                      |
| `leyyo commit "<message>"` | commits everything, raising the version of every workspace when needed |
| `leyyo publish`            | pushes, tests, builds and publishes every workspace the registry lacks |

The tests of a server run when its keys are set and are skipped otherwise: PostgreSQL with the
`SQL_POSTGRES_*` keys of the `ly-postgres` container of the leyyo catalog, MongoDB with the
`DOCUMENT_MONGODB_*` keys of `ly-mongo`.
