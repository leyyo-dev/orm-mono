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
text with the prefix `leyyo.orm` (`leyyo.orm.TypeormEntity`); no package has a `src/fqn.ts`.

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

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, with hierarchical ids
  (`[1.1.2] ...`).
- Helpers the workspaces' tests share (`metricsRecorder`, `serverOf`) are in the root's
  `test/support.ts`.
- Test runs are quiet: test workers write nothing to stdout (`vitest.setup.ts`).

## Before committing

`npm run check` must pass. Every commit raises the version, the same in every workspace:
`leyyo commit "<message>"` raises the build number when needed (`leyyo bump minor` and the like
for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit whose version is not
greater than the one in `HEAD`.
