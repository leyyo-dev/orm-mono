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

| Type       | MikroORM driver                | Connection                                                              |
| ---------- | ------------------------------ | ----------------------------------------------------------------------- |
| `postgres` | `PostgreSqlDriver`             | the pool of `@leyyo/sql-postgres`, shared with an attached connection   |
| `mysql`    | `MySqlDriver`                  | the pool of `@leyyo/sql-mysql`, shared with an attached connection      |
| `sqlite`   | `SqliteDriver` (`node:sqlite`) | the database of `@leyyo/sql-sqlite`, shared with an attached connection |
| `mssql`    | `MsSqlDriver`                  | a pool of its own (tedious), from the settings of `@leyyo/sql-mssql`    |

The shared types run through the Kysely dialects of `@leyyo/sql-kysely`, which never end the leyyo
driver's pool (orm-t82, orm-t93). SQL Server's MikroORM driver runs on tedious, not on the `mssql` pool of the leyyo
driver, so it opens its own; `database` refuses there (`leyyo.orm.mikroorm.own-pool`). Oracle is
not a type yet.

## Setup

```bash
npm install @leyyo/core @leyyo/orm @leyyo/entity-types @leyyo/orm-mikroorm @leyyo/sql @leyyo/sql-kysely @leyyo/sql-postgres # or sql-mysql, sql-sqlite, sql-mssql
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

## Lookups and search

`@InLookup` and `@Search('high' | 'middle')` of `@leyyo/orm` work as in the other adapters: `lookups`,
`lookupsOf`, `search` and `reindex` on the instance; created, updated and deleted entities are
written into the index by a subscriber. `nativeUpdate` and `nativeDelete` carry no entity and are
not seen; `reindex` covers them.

## Lifecycle, health and metrics

`OrmMikroormHost` starts every instance at bootstrap and closes them at shutdown; a shared
connection closes with its own lifecycle. Through the contracts of `@leyyo/core` (served once the application imports `@leyyo/app-infra`), an instance that owns
its connection gets a non-critical health check, `orm-mikroorm-<name>`. Every query of the shared
types is measured on its Kysely connection, by its first keyword (never the query; orm-t82). SQL
Server's queries run on MikroORM's own pool, so they are measured through MikroORM's logger: every
query reaches `logQuery` with its time (whole milliseconds) and its level, whether the debug mode
logs it or not; a `loggerFactory` of `.native(...)` still logs as before (orm-t222):

`OrmMikroormHost` starts after `SearchHost` of `@leyyo/search` and stops before it, whatever the order of the imports or of the classes, so the engine of `.search(...)` may be left without `.attach()` and is never opened by hand: `SearchHost` attaches it before the indexes are made, and it opens on its first call (orm-t216). Without `@leyyo/search` there is nothing to order.

| Metric                            | Type      | Labels                              |
| --------------------------------- | --------- | ----------------------------------- |
| `mikroorm_queries_total`          | counter   | `connection`, `statement`, `result` |
| `mikroorm_query_duration_seconds` | histogram | `connection`, `statement`           |

## Errors

MikroORM turns every error of the driver into its own exception and has no hook to replace it, so
the application maps it: `throw item.mapError(e)` gives `SqlDuplicateError` (409) for
`UniqueConstraintViolationException`, `SqlIntegrityError`, `SqlDeadlockError`, `SqlUnavailableError`
(`SqlConstraintError` on an older `@leyyo/sql`). A failure of the search engine is logged, never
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
