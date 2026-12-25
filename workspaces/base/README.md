<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░█████████████
░██    ░██░███    ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
 ░███████ ░██     ░██   ░██   ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/orm

The base of the ORM adapters of leyyo/orm-mono. Applications do not use it directly; they install
an adapter (`@leyyo/orm-prisma`, ...), which builds on it.

- `createOrmPool<T>(kind)`: the named pool of an adapter's instances: `get(name?)` (a
  `DeveloperError` `leyyo.orm.not-found` when missing), `find(name?)`, `list()`, `$testReset()`.
  Names are kebab-case and unique within the pool; `main` when none is given.
- `OrmSetup<T>`: the base of every adapter's setup. Each setup method is called once
  (`leyyo.orm.repeated-option`, orm-t53), required ones are checked at `.attach()`
  (`leyyo.orm.missing-options`), a setup is attached once (`leyyo.orm.attached`, orm-t55), and a
  setup never attached is attached at the start (orm-t46). `.optional()` makes the instance optional.
- The instances are connections of `connections` of `@leyyo/core`, area `orm-<kind>`
  (e.g. `orm-typeorm`): a required one that cannot open stops the start; an
  optional one (`.optional()`) is logged as down, once, tried again in the background (its
  `resolve`, then its `ping` when it has one) and shown as not required by `/infra/ready`;
  `OrmUnavailableError` (503) is its unavailable error. Its operations run in the ORM's own
  library, so they are not stopped while it is down; they fail with the library's error, and the
  instance's `native` is a `DeveloperError` until it opened. At shutdown the tries stop and an
  instance that fails to close is logged as a warning; the others still close.

- `ormShare.find(own, attached, { kind, name })`: the attached connection of a leyyo data source
  (`sqls`, `documents`) with the same driver and parameters as a connection the adapter built,
  which the adapter shares instead of opening its own (`dsr.5.5`); `leyyo.orm.ambiguous-share` when
  several match. Every option counts but `eager`, which only says when a connection opens
  (orm-t265). A connection to the same database and user that differs in another option, or has a
  `.native(...)`, is not shared: a warning names the options that differ (never their values), since
  what the instance writes is then outside the transactions of that connection (orm-t266).
  `ormShare.open(...)` opens the shared connection with the instance (orm-t277).

  **Behaviour change (2026-12-24):** before, `eager: true` on one side alone gave the instance a
  pool of its own without a word, and its writes stayed after a rollback of `@Transactional`; and a
  shared connection nothing had used yet stayed closed, so the first query of the instance failed
  with `leyyo.sql.not-open`.

- **An open that is given up.** `resolve(signal)` of an instance gets the signal of `connections`
  (`CONNECTIONS_OPEN_TIMEOUT_MS`): when it aborts, the open fails at once with
  `OrmUnavailableError` or `SqlUnavailableError`, what the library still opens is closed, and the next
  open starts over (orm-t280, orm-t282, orm-t284, orm-t286, orm-t288, orm-t290 to orm-t292). The
  migrations of TypeORM are not cut in the middle.

  **Behaviour change (2026-12-24):** before, the open went on behind the deadline and every later one
  waited for it.

- `ormPgSilence.watchPool(pool)` ends a client of `pg` whose statement ran out of `query_timeout`, for
  an adapter on such a pool. That limit rises with a `statement_timeout` a statement sets: after
  `SET LOCAL statement_timeout = 0` there is none until the transaction ends (orm-t293). It never falls
  below that of the pool, a rollback brings back the one before (also a `COMMIT` the server answers
  with `ROLLBACK`, orm-t312), and a value that is not readable (a bound one) lifts it (orm-t307). A
  setting inside a quoted value or a comment is none (orm-t311).
- `ormMysqlSilence.watchPool(pool, { limitMs, errorOf, connect })` does the same for `mysql2`, which has
  no such limit for a pool; schema work (`ALTER TABLE`, ...) is never cut (orm-t294). The limit rises with
  `max_execution_time` of the session or of a hint and with MariaDB's `max_statement_time` (orm-t309);
  `= DEFAULT` counts as none, since the global value is not known here.
  With `connect` (mysql2's `createConnection`) the thread of the cut statement is ended on the server
  (`KILL CONNECTION`, orm-t310), a whole procedure too (orm-t315); `KILL QUERY` would end only its
  present step. A new connection may reach another server, where the id is somebody else's, so the
  thread is looked at first. Give the pool `connectAttributes: ormMysqlSilence.attributesOf(own)`: its
  connections then tell the server at their login which pool they are of (`leyyo_pool`, no statement
  more), and only a thread of the same pool is ended (orm-t313, orm-t318). For a pool without it,
  where the server keeps no attributes (performance schema off, the default of MariaDB) or when the two
  connections come from different addresses, the thread must run a statement of the same user for as
  long (orm-t316, orm-t317, orm-t321), so a long procedure may run on there. Behind a proxy that gives ids of its own nothing is ended.
  Without `connect`, or when the thread is not found or the kill fails (both log a warning), the
  statement may run on and its outcome is unknown.
  `ormOracleStall.watchPool(pool, timeoutMs, errorOf)` holds the calls of node-oracledb to their
  `callTimeout`: a statement that waits for a locked row does not end at it, so a second later the call
  fails and its connection is dropped (orm-t295). The limit is that of the whole statement, with the
  fetch of its rows. The dropped session keeps its place in the pool until the server ends its call;
  node-oracledb has no public way to end the socket.
- `ormLimitLift.run(() => migrator.up())` runs work without the client's limits on PostgreSQL and MySQL
  (`mysql2`). The migrations, `synchronize()` and `dropDatabase()` of TypeORM and `sync()` of Sequelize
  run in it; wrap migrations you run yourself, when a statement may take longer than
  `statementTimeoutMs`. The limits of the server stay: lift them in the migration.

- `ormModel.fields(Class)`: the `@Field`s of a DTO class as models the Mongoose, TypeORM and
  MikroORM adapters build their schemas from: the kind (`string`, `integer`, `date`, `array`,
  `map`, `embedded`, ...), whether it is required or nullable, the values of a literal union, the
  item of a collection or map, the class of an embedded DTO and the limits of its validators
  (`minLength`, `maxLength`, `minimum`, `maximum`, `pattern`, read from their JSON Schema parts).
  A type name no module defines (`@Field('text')`, `@Field('integer')`: database words, no type
  names of the platform) is the developer error `leyyo.orm.unknown-field-type`, never a JSON column
  (orm-t221).
- `@InLookup(key)`, `@Search(level, { type? })`, `@SearchIndex(name)` and `OrmListing`: the lookups of a
  model (`{ id, name, icon, color, bgColor, url }` of `@leyyo/entity-types`) and its search index
  in an engine of `@leyyo/search`: the index spec and documents, `lookups` (a page in the shape of
  the list endpoints; a query goes to the index), `lookupsOf`, `search`, `reindex`. An adapter makes
  one per model with its rows and keeps the index current from its write hooks. A `@Secret` field
  never goes into the index (also with `@Search`), a `@Pii` one only as a `@Search` field, a choice
  the model made on purpose; neither is a `low` text (orm-t202). `lookupsOf` leaves
  out the ids the key cannot hold (`OrmIdType`: `number`, `bigint`, `uuid`, `object-id`; by the
  `@Field` of the id, or what the adapter knows), so they never reach the database (orm-t31,
  orm-t32).
  `ormSearchEngines.resolve(ref)` finds an engine by name or takes it as it is, at bootstrap.
  An engine whose setup said `.optional()` and that is down at the start (or does not answer in
  time) never stops it: `attachSearch` logs it and makes the indexes when the engine comes back
  (`Connection.onRestore` of `@leyyo/core`), or before the first search or index write that finds
  it up; until then a search fails with the engine's `SearchUnavailableError` (503) and an index
  write is logged for a `reindex` (orm-t203). A required engine that fails stops the start.
- `ORM_SEARCH_HOST` (internal, for the adapters): `SearchHost` of `@leyyo/search`, read without
  importing the optional peer. The adapters' hosts start with `@OnBootstrap({ after: [ORM_SEARCH_HOST] })`
  and stop with `@OnShutdown({ before: [ORM_SEARCH_HOST] })`, so their indexes are made once the
  engines are attached (an engine opens on its first call) and the adapters close before their
  engines, whatever the order of the imports or of the classes. An engine left without `.attach()`
  needs no `connect()` by hand. Without `@leyyo/search` it names a token no class has, which orders
  nothing.
- `OrmListing.keepIndexed(work)`: an index write that follows a database write; a failure of the
  engine is logged, never thrown to the writer (whose row is written already and who would write
  it twice on a retry; orm-t213). There is no outbox: `reindex` brings a missed write back. The adapters
  index after the commit where the ORM tells it (TypeORM's `afterTransactionCommit`, Sequelize's
  `transaction.afterCommit`, Prisma's `$transaction`); MikroORM and Mongoose index inside the
  transaction, so a rolled-back row may reach the index, where reads leave it out.
- `ormErrorMapper.map(e, classes, database?, params?)`: the error class of leyyo for an error of an ORM
  (`OrmErrorKind`: `duplicate`, `integrity`, `deadlock`, `unavailable`, `timeout`), from the codes
  and classes the ORMs give (Prisma's `P2002`, Sequelize's and MikroORM's classes, MongoDB's
  `11000`, better-sqlite3's codes), else from the library error inside the ORM's error, mapped by
  the leyyo connection (`SqlBase.mapError`); other errors stay as they are. `sqlClassesOf(sql)`
  takes the newest classes of the installed `@leyyo/sql` (`SqlDuplicateError`, else
  `SqlConstraintError`). `params` are what the messages of the classes need (`{ database, op }`
  for `@leyyo/sql`, `{ store, op }` for `@leyyo/document`); the mapper adds what the error tells
  (the failed constraint; a taken key of MongoDB's collection, index and key fields, never their
  values; orm-t191). A taken key also gets its `table` and `fields`, never their values: Prisma's
  `meta.target` (or its driver adapter's constraint), Sequelize's `fields`, MongoDB's
  `keyPattern`; else the driver under the ORM (SQLite's `UNIQUE constraint failed: t.a` for TypeORM, PostgreSQL's `detail` for MikroORM); through the leyyo connection, what the driver tells and `.uniques(...)` declares (orm-t194, orm-t195).
  A service turns it into its own error of the field (`e.fields.includes('email')`), which a front
  end shows under that field; "this e-mail is taken" is never an async validator. Each adapter has
  `mapError(e, op?)`, `op` being `execute` by default.
- `OrmMetricsImpl`: the two metrics of an adapter, created through `metricFactory` of
  `@leyyo/core` at their first use.
- What the adapters share instead of copying it (`mon.3.11`): `ormRelational.create(...)` makes
  the decorators of the TypeORM and MikroORM adapters (entity, `@PrimaryKey`, `@Index`, the four
  relations, the ORM's own field options) under each adapter's names (`leyyo.orm.TypeormEntity`)
  and their reader (`typeormMeta`); `ormInject.create(prefix, pool)` makes `@Inject{Adapter}`;
  `ormHost.open(...)` / `.close(...)` are the bootstrap and shutdown of the hosts;
  `ormSqlType.entryOf(...)` and `.build(...)` are `.configure(type)` of the SQL adapters
  (`leyyo.orm.{kind}.unknown-type`, `.missing-driver`); `ormSqlType.timeoutsOf(settings)` fills the
  default time limits of the SQL drivers (`SQL_TIMEOUT_DEFAULTS`: connect 10 s, acquire 15 s,
  statement 5 min; a value given, `0` included, stays) into the settings of a server, so a pool
  that TypeORM, Sequelize, Prisma or MikroORM opens itself is bounded like a leyyo driver's
  (`dsr.10.3`).
- The literals the adapters share: `OrmOnDelete` (`CASCADE`, `SET NULL`, `RESTRICT`, `NO ACTION`,
  SQL's referential actions in their own form, the leyyo `lit.2.1`; MikroORM gets them in lower
  case) and `OrmRelationKind` (`many-to-one`, ...), with their texts.
