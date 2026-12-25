<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░█████████████
░██    ░██░███    ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
 ░███████ ░██     ░██   ░██   ░██

               ░██░██
                  ░██
░█████████████ ░██░██    ░██░██░████░███████  ░███████ ░██░████░█████████████
░██   ░██   ░██░██░██   ░██ ░███   ░██    ░██░██    ░██░███    ░██   ░██   ░██
░██   ░██   ░██░██░███████  ░██    ░██    ░██░██    ░██░██     ░██   ░██   ░██
░██   ░██   ░██░██░██   ░██ ░██    ░██    ░██░██    ░██░██     ░██   ░██   ░██
░██   ░██   ░██░██░██    ░██░██     ░███████  ░███████ ░██     ░██   ░██   ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 orm
🟩 mikroorm
🟩 sql
🟩 database
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/orm-mikroorm

MikroORM with entities built from the `@Field`s of a DTO class, through MikroORM's
`EntitySchema` (no MikroORM decorators). It runs on a pool of the type's SQL driver
(`@leyyo/sql-postgres`): the attached connection with the same parameters is shared (`dsr.5.5`),
otherwise the instance opens one of its own. MikroORM reaches the pool through a Kysely
`PostgresDialect`; its `close()` never ends a shared pool (orm-t93).

## Database types

| Type       | MikroORM driver                | Connection                                                                  |
| ---------- | ------------------------------ | --------------------------------------------------------------------------- |
| `postgres` | `PostgreSqlDriver`             | the pool of `@leyyo/sql-postgres`, shared with an attached connection       |
| `mysql`    | `MySqlDriver`                  | the pool of `@leyyo/sql-mysql`, shared with an attached connection          |
| `sqlite`   | `SqliteDriver` (`node:sqlite`) | the database of `@leyyo/sql-sqlite`, shared with an attached connection     |
| `mssql`    | `MsSqlDriver`                  | a pool of its own (tedious), from the settings of `@leyyo/sql-mssql`        |
| `oracle`   | `OracleDriver`                 | a pool of its own (node-oracledb), from the settings of `@leyyo/sql-oracle` |

The shared types run through the Kysely dialects of `@leyyo/sql-kysely`, which never end the leyyo
driver's pool (orm-t82, orm-t93). SQL Server's MikroORM driver runs on tedious, not on the `mssql` pool of the leyyo
driver, so it opens its own; `database` refuses there (`leyyo.orm.mikroorm.own-pool`).

**Behaviour change (2026-12-24):** a shared connection nothing had used yet is opened with the
instance; before, the start failed with `leyyo.sql.not-open` (orm-t270).

**Behaviour change (2026-12-24):** the pools MikroORM opens itself (`mssql`, `oracle`) follow the
transport policy of `@leyyo/core` like the other ORM adapters. Before, `ssl` of `mssql` was dropped and
the connection went without encryption, also with `ssl: true`, and nothing was reported at attach.

- On `mssql`, `ssl: true`, and a host off loopback without `ssl`, is encrypted with the server's
  certificate verified; a server without TLS, or with a certificate Node does not trust, then fails
  the connect (orm-t261). On loopback without `ssl` nothing changes (orm-t262).
- `ssl: false` off loopback is refused at attach (options in code) or when the instance opens (the
  driver's config) with `leyyo.core.transport.refused`, on `oracle` too (orm-t263, orm-t264).
- Fix: turn TLS on at the server; the CA of a private certificate goes to Node
  (`NODE_EXTRA_CA_CERTS=/etc/ssl/certs/db-ca.pem`). Only when something else protects the path (a
  service mesh doing mTLS, a closed network), say `ssl: false` with
  `insecure: { reason: 'mTLS by the mesh' }` in the driver's options, or `SQL_<TYPE>_SSL=false` with
  `SQL_<TYPE>_INSECURE_REASON`.

**SQLite with several processes on one file.** A transaction of MikroORM, also the one a `flush()`
opens, takes the write lock when it starts (`begin immediate`), as those of `@leyyo/sql-sqlite`, and
waits for it at most `busyTimeoutMs` of the driver (5 s by default; the wait blocks the event loop).
With SQLite's plain `begin` a write after a read fails at once while another process writes,
whatever the timeout. Say `readOnly: true` for one that only reads
(`em.transactional(work, { readOnly: true })`): it takes no write lock and runs beside a writer
(orm-t248). MikroORM's query log shows `begin` for both.

### Oracle

MikroORM's Oracle connection makes its own node-oracledb pool and sets the schema of every session
itself, so it takes no outside pool either: the instance opens one from the settings of
`@leyyo/sql-oracle` (`SQL_ORACLE_*`), and `database` refuses as on SQL Server (orm-t223, orm-t224).

- `database` of the settings is the service of the address (`FREEPDB1`), as in the leyyo driver;
  the address goes over `tcps` where the leyyo drivers turn TLS on (off loopback, or `ssl: true`).
- To MikroORM the "database" of Oracle is a schema: the instance works in the schema of its
  `user`. A plain user is an Oracle name (`leyyo` is `LEYYO`); one written in double quotes keeps
  its case.
- `statementTimeoutMs` is the call timeout of every session, set when the session opens; an
  `onCreateConnection` of `.native(...)` runs after it. A statement that waits for a locked row does not
  end at it: a second later the call fails and its connection is dropped (orm-t303; before 2026-12-24
  the caller waited as long as the row was locked). The limit is that of the whole statement, with the
  fetch of all its rows: raise it for a large result. A dropped session gives its place in the pool back
  only when the server ends its call. `connectTimeoutMs` (in whole seconds) and
  `pool.acquireTimeoutMs` (node-oracledb's `queueTimeout`) reach the pool; `pool.min` and
  `pool.max` are MikroORM's.
- MikroORM loads node-oracledb itself (`@mikro-orm/oracledb` pins its version, so npm may install
  it next to the one of `@leyyo/sql-oracle`), and the adapter never turns thick mode on for it:
  the Instant Client of a leyyo connection (`libDir`) is that connection's.
- Oracle takes one statement a call: run a schema script through `native.schema.execute(sql)`,
  which sends its statements one by one, not through `getConnection().execute(sql)`.
- MikroORM quotes its names, so its tables keep the case of the entity (`"books"`), unlike a table
  made with a plain `CREATE TABLE books` (`BOOKS`).

## Setup

```bash
npm install @leyyo/core @leyyo/orm @leyyo/entity-types @leyyo/orm-mikroorm @leyyo/sql @leyyo/sql-kysely @leyyo/sql-postgres # or sql-mysql, sql-sqlite, sql-mssql, sql-oracle
```

MikroORM comes with this package; import it from here (`import { mikroorm } from
'@leyyo/orm-mikroorm'`).

```ts
import { Field } from '@leyyo/core';
import { Search } from '@leyyo/orm';
import { ManyToOne, MikroormEntity, OrmMikroorm, PrimaryKey } from '@leyyo/orm-mikroorm';

@MikroormEntity('books')
export class Book {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @Search('high')
  title!: string;
  @Field('unknown')
  @ManyToOne(() => Author, { inverse: 'books' })
  author!: Author;
}

// The connection's settings come from SQL_POSTGRES_* (a name adds itself: SQL_POSTGRES_REPORTS_*).
OrmMikroorm.create().configure('postgres').entities(Book, Author).search().attach();
```

| Method                       | Required | What it takes                                                             |
| ---------------------------- | -------- | ------------------------------------------------------------------------- |
| `.configure(type, options?)` | yes      | the type (`postgres`) and the options of its SQL driver, or none          |
| `.entities(...)`             | yes      | classes with `@MikroormEntity`, or `EntitySchema`s written by hand        |
| `.schema(hook)`              | no       | `(metadata, cls) => metadata`: changes an entity schema before it is made |
| `.native(options)`           | no       | MikroORM's own options: `debug`, `subscribers`, `filters`, ...            |
| `.search(engine?)`           | no       | the engine of `@leyyo/search` for lookups and search                      |

## From `@Field` to the properties

Texts are `text` (`string(n)` with `@MaxLength`), a union of literals an `enum`, `integer`,
`double`, `bigint`, `boolean`, `datetime`; arrays, maps, embedded classes, `object` and `unknown`
are `json`, so the schema stays the same on every driver. A field without `undefined` or `null` is
not nullable; the table is the class name in snake_case unless `@MikroormEntity` names it.

| Decorator                                              | What it adds                                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `@MikroormEntity(table?, { schema, name })`            | the entity                                                                             |
| `@PrimaryKey({ generated })`                           | the primary key; `increment` or `uuid`                                                 |
| `@Index({ isUnique, name })`                           | an index of a field; on the class with `fields`, a compound one                        |
| `@ManyToOne`, `@OneToOne`, `@OneToMany`, `@ManyToMany` | a relation (`inverse`, `onDelete` of `OrmOnDelete`, `isEager`, `isCascade`, `isOwner`) |
| `@Property({ ... })`                                   | MikroORM's own options of the property; they win                                       |

## Use

MikroORM's identity map is per entity manager: take a new one per unit of work with `fork()`.

```ts
@Injectable()
export class BookService {
  @InjectMikroorm()
  accessor db!: OrmMikroorm;

  async rename(id: number, title: string) {
    const em = this.db.fork();
    const book = await em.findOneOrFail(Book, id);
    book.title = title;
    await em.flush();
  }
}
```

**A PostgreSQL server that falls silent** (a frozen host, dropped packets) ends no statement at its
`statement_timeout`. The pool is the one of `@leyyo/sql-postgres`, whose `query_timeout` ends the wait
of the client; the instance then ends that client, so a `ROLLBACK` does not wait behind the lost
statement and the pool never gives the client out again (orm-t285). It needs a
`@leyyo/sql-postgres` that sets `query_timeout`; an older one leaves the statement waiting. On MySQL
`@leyyo/sql-kysely` ends such a connection at `statementTimeoutMs` (orm-t304), an `ALTER TABLE` of a
migration too: raise it for long ones.

### `@Transactional` of `@leyyo/sql`

On `postgres`, `mysql` and `sqlite`, where MikroORM runs on the connection of the leyyo driver, a
transaction of that connection (`@Transactional`, `database.transaction(...)`) covers the
statements of MikroORM: inside its work they run on the client the transaction holds, so a `flush()`
is committed and rolled back with it, next to the connection's own statements. A transaction of
MikroORM inside it (`em.transactional(...)`, the one a `flush()` opens) is a savepoint of that
transaction: a throw undoes only its own writes, and its isolation level is not applied. Outside
one, a transaction of MikroORM is its own (orm-t243, orm-t244, orm-t245).

```ts
@Transactional()
async lend(id: number): Promise<void> {
  await this.db.database.execute('UPDATE shelf SET free = free - 1 WHERE id = $1', [id]);
  const em = this.db.fork();
  em.create(Loan, { shelfId: id });
  await em.flush(); // the same transaction
}
```

On `mssql` and `oracle` MikroORM opens a pool of its own, which no transaction of a leyyo
connection can cover: its statements are committed on their own, also when the transaction rolls
back. Keep the writes that must succeed or fail together on one side there.

**MySQL deadlocks.** MySQL rolls the whole transaction back on a deadlock (error 1213), but MikroORM does
not end its own transaction: code that catches the error and goes on commits its later statements one by
one. Let the error leave the work of the transaction and run all of it again. Inside a transaction of the leyyo connection
`@leyyo/sql-kysely` refuses the later statements, from the version that asks `@leyyo/sql-mysql` for it.

## Lookups and search

`@InLookup` and `@Search('high' | 'middle')` of `@leyyo/orm` work as in the other adapters: `lookups`,
`lookupsOf`, `search` and `reindex` on the instance; created, updated and deleted entities are
written into the index by a subscriber. `nativeUpdate` and `nativeDelete` carry no entity and are
not seen; `reindex` covers them.

## Lifecycle, health and metrics

`OrmMikroormHost` starts every instance at bootstrap and closes them at shutdown; a shared
connection closes with its own lifecycle. Through the contracts of `@leyyo/core` (served once the application imports `@leyyo/app-infra`), an instance that owns
its connection gets a non-critical health check, `orm-mikroorm-<name>`. Every query of the shared
types is measured on its Kysely connection, by its first keyword (never the query; orm-t82). The
queries of SQL Server and Oracle run on MikroORM's own pool, so they are measured through
MikroORM's logger: every query reaches `logQuery` with its time (whole milliseconds) and its
level, whether the debug mode logs it or not; a `loggerFactory` of `.native(...)` still logs as
before (orm-t222, orm-t224):

`OrmMikroormHost` starts after `SearchHost` of `@leyyo/search` and stops before it, whatever the order of the imports or of the classes, so the engine of `.search(...)` may be left without `.attach()` and is never opened by hand: `SearchHost` attaches it before the indexes are made, and it opens on its first call (orm-t216). Without `@leyyo/search` there is nothing to order.

| Metric                            | Type      | Labels                              |
| --------------------------------- | --------- | ----------------------------------- |
| `mikroorm_queries_total`          | counter   | `connection`, `statement`, `result` |
| `mikroorm_query_duration_seconds` | histogram | `connection`, `statement`           |

## Errors

MikroORM turns every error of the driver into its own exception and has no hook to replace it, so
the application maps it: `throw item.mapError(e)` gives `SqlDuplicateError` (409) for
`UniqueConstraintViolationException`, `SqlIntegrityError`, `SqlDeadlockError`, `SqlUnavailableError`
(`SqlConstraintError` on an older `@leyyo/sql`). On a type with MikroORM's own pool (`mssql`,
`oracle`) there is no leyyo connection to read a raw error of the library, so only the errors
MikroORM names itself are mapped: those of its entity manager, not of a statement run on
`getConnection()` (orm-t224). A failure of the search engine is logged, never
thrown to the flush (orm-t95, orm-t213); the hooks run inside the flush's transaction, so a
rolled-back row may reach the index, where reads leave it out.

| Key                                 | When                                                  |
| ----------------------------------- | ----------------------------------------------------- |
| `leyyo.orm.mikroorm.not-an-entity`  | a class of `.entities(...)` without `@MikroormEntity` |
| `leyyo.orm.mikroorm.no-primary-key` | an entity class without `@PrimaryKey`                 |
| `leyyo.orm.mikroorm.no-entities`    | `.entities()` without an entity                       |
| `leyyo.orm.mikroorm.unknown-type`   | `.configure(...)` with a type that is not supported   |
| `leyyo.orm.mikroorm.missing-driver` | the type's SQL driver package is not installed        |
| `leyyo.orm.ambiguous-share`         | several attached connections have the parameters      |
| `leyyo.orm.not-resolved`            | `native` or `fork()` before bootstrap                 |
