# Contributing

A Leyyo monorepo (the leyyo `mon` rules). Its packages live in `workspaces/<folder>` and share one
version; the root `workspaces` field lists them in build order. The developer tools (bump, commit,
publish, banner, generate) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing
a CI runs needs it.

## Dependencies

- `@leyyo/core` comes from the registry; it is a peer dependency of every package, and a dev
  dependency for its own tests.
- Inside this repository packages resolve to their source through the `@leyyo/orm-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Every Leyyo monorepo has its own condition, so packages of another one resolve to their `dist/`.

## Code

English, JSDoc on every export, `.ts` extensions in relative imports, `import type`, full
strictness, no `any`, standard TC39 decorators, `@leyyo/core` imported first. FQNs are written as
text with the prefix `leyyo.orm` (`leyyo.orm.TypeormEntity`); no package has a `src/leyyo/namespace.ts`.

- The literals of a package are registered in its `src/literals.ts` (`defineLiteral`), with their
  texts in `src/assets/i18n/en.json` and a texts test.
- What the adapters share lives in `@leyyo/orm`: `OrmMetricsImpl` (an adapter's metrics extend it
  and add `executed(...)`; `OrmMetricsImpl.statementOf(sql)` gives the statement label),
  `ormInfra.attach(...)` (the metrics and the health checks of a host), `OrmListing.idValueOf`,
  the decorators of TypeORM and MikroORM (`ormRelational`), `@Inject{Adapter}` (`ormInject`), the
  bootstrap and shutdown of the hosts (`ormHost`), `.configure(type)` of the SQL adapters
  (`ormSqlType`) and the shared literals (`OrmOnDelete`, `OrmRelationKind`). Code two adapters need
  goes there, never into a copy per adapter (the leyyo `mon.3.11`); a host stays a class per
  adapter, since it joins the application.

## Decisions

- **Transactions on SQLite start with the write lock** (decided by proposal (2026-12-24),
  common-2070). SQLite refuses at once, whatever the busy timeout, a write after a read of the same
  transaction when another process wrote in between. Three processes with ten read-then-write
  transactions each lost, of 30: Drizzle 28, MikroORM 28 (both also without a busy timeout then),
  Prisma 11, Sequelize 8, TypeORM 18; now none (orm-t247 to orm-t251). The ORM's own option per
  transaction wins, one declared read-only stays deferred, savepoints are not affected. How:

  | Adapter   | Through                                                                               |
  | --------- | ------------------------------------------------------------------------------------- |
  | Drizzle   | its `behavior` option, `immediate` when missing                                       |
  | MikroORM  | the SQLite dialect of `@leyyo/sql-kysely` 2.0.35; nothing here                        |
  | Prisma    | the driver adapter's contract: `COMMIT` and `BEGIN IMMEDIATE` right after its `BEGIN` |
  | Sequelize | its `transactionType`, per transaction                                                |
  | TypeORM   | its `driver` option: a plain `BEGIN` of better-sqlite3 is made immediate              |

- **Sequelize's transactions on SQLite queue in the process** (decided by proposal (2026-12-24)).
  Each has a connection of its own, and sqlite3 waits for the lock in a thread of Node's pool: with
  only `IMMEDIATE`, 6 of 12 concurrent transactions of one process failed after 62 s, since the
  waiting ones left no thread for the holder; with the queue all 12 commit in 63 ms.
- **Two copies of SQLite on one file in a process are refused** (decided by proposal (2026-12-24),
  common-2070). better-sqlite3 (Prisma, TypeORM) and sqlite3 (Sequelize) bring a SQLite of their own;
  measured, every pair with each other and with `node:sqlite` writes at once and corrupts the file, with
  WAL too (the numbers are in `docs/design.md` of leyyo/sql-mono). An adapter whose library brings its
  own holds the file in `sqliteFiles` of `@leyyo/sql-sqlite`, already its peer, before it opens it and
  until it is closed (`holdOf` of its type entry). The loaded module of the library tells the copy, so
  Prisma and TypeORM on one better-sqlite3 go together and on two they do not. Drizzle and MikroORM run
  on a `SqlSqlite`, which holds the file itself. A new adapter with a library of its own does the same.
- **TypeORM's migrations on SQLite read what is pending inside their transaction** (decided by
  proposal (2026-12-24), common-2070), so processes that start together run them once
  (`TypeormSqliteMigrations`). TypeORM's own `MigrationExecutor` runs them, in the transaction given to
  it. Refusing `migrationsRun` was weighed and left out: the way out, `@leyyo/sql-migrate`, runs on a
  `SqlSqlite`, a second copy of SQLite on the file. The modes `each` and `none` have no one transaction
  to hold, and the server databases need a lock of their own; both stay TypeORM's.
- **A Sequelize connection to SQLite that did not open closes at once** (2026-12-24): sqlite3 never
  answers the close of such a database, so the failed start hung instead of telling its error
  (orm-t255).

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[orm-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Helpers the workspaces' tests share (`metricsRecorder`, `serverOf`) are in the root's
  `test/support.ts`. The common ones come from the registry: `testTool` of `@leyyo/core/testing`
  (`codeOf`, `errorOf`, `envOf` for the server keys), `guardSuite` of `@leyyo/test/vitest` for
  every `guard.test.ts` and `vitestKit.tempFolder` for the SQLite files.
- Test runs are quiet: test workers write nothing to stdout (`vitest.setup.ts`).
- A run against the real servers is recorded in `docs/real-runs.json`: every suite gated on a
  server's keys says what it runs against (`vitestKit.useRealRun(...)` of `@leyyo/test/vitest`,
  first in its `describe`). Record with a full run, the server keys set and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`), never with a filter (`-t`, one file): the line counts the tests
  that ran. Without the switch nothing is written.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
