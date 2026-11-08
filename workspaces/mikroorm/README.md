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

# @leyyo/orm-mikroorm

MikroORM with entities built from the `@Field`s of a DTO class, through MikroORM's
`EntitySchema` (no MikroORM decorators). It runs on a pool of the type's SQL driver
(`@leyyo/sql-postgres`): the attached connection with the same parameters is shared (`dsr.5.5`),
otherwise the instance opens one of its own. MikroORM reaches the pool through a Kysely
`PostgresDialect`; its `close()` never ends a shared pool.

## Setup

```bash
npm install @leyyo/core @leyyo/orm @leyyo/orm-mikroorm @leyyo/sql @leyyo/sql-postgres
```

MikroORM comes with this package; import it from here (`import { mikroorm } from
'@leyyo/orm-mikroorm'`).

```ts
import { Field } from '@leyyo/core';
import { Search } from '@leyyo/orm';
import { ManyToOne, MikroormEntity, OrmMikroorm, PrimaryKey } from '@leyyo/orm-mikroorm';

@MikroormEntity('books')
export class Book {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @Search('high') title!: string;
  @Field('unknown') @ManyToOne(() => Author, { inverse: 'books' }) author!: Author;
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
| `.search(engine?)`           | no       | the engine of `@leyyo/search` for pairs and search                        |

## From `@Field` to the properties

Texts are `text` (`string(n)` with `@MaxLength`), a union of literals an `enum`, `integer`,
`double`, `bigint`, `boolean`, `datetime`; arrays, maps, embedded classes, `object` and `unknown`
are `json`, so the schema stays the same on every driver. A field without `undefined` or `null` is
not nullable; the table is the class name in snake_case unless `@MikroormEntity` names it.

| Decorator                                              | What it adds                                                          |
| ------------------------------------------------------ | --------------------------------------------------------------------- |
| `@MikroormEntity(table?, { schema, name })`            | the entity                                                            |
| `@PrimaryKey({ generated })`                           | the primary key; `increment` or `uuid`                                |
| `@Index({ isUnique, name })`                           | an index of a field; on the class with `fields`, a compound one       |
| `@ManyToOne`, `@OneToOne`, `@OneToMany`, `@ManyToMany` | a relation (`inverse`, `onDelete`, `isEager`, `isCascade`, `isOwner`) |
| `@Property({ ... })`                                   | MikroORM's own options of the property; they win                      |

## Use

MikroORM's identity map is per entity manager: take a new one per unit of work with `fork()`.

```ts
@Injectable()
export class BookService {
  @InjectMikroorm() accessor db!: OrmMikroorm;

  async rename(id: number, title: string) {
    const em = this.db.fork();
    const book = await em.findOneOrFail(Book, id);
    book.title = title;
    await em.flush();
  }
}
```

## Pairs and search

`@InPair` and `@Search('high' | 'middle')` of `@leyyo/orm` work as in the other adapters: `pairs`,
`pairsOf`, `search` and `reindex` on the instance; created, updated and deleted entities are
written into the index by a subscriber. `nativeUpdate` and `nativeDelete` carry no entity and are
not seen; `reindex` covers them.

## Lifecycle and health

`OrmMikroormHost` starts every instance at bootstrap and closes them at shutdown; a shared
connection closes with its own lifecycle. With `@leyyo/app-infra` imported, an instance that owns
its connection gets a non-critical health check, `orm-mikroorm-<name>`. Metrics are not measured
yet.

## Errors

| Key                                 | When                                                  |
| ----------------------------------- | ----------------------------------------------------- |
| `leyyo.orm.mikroorm.not-an-entity`  | a class of `.entities(...)` without `@MikroormEntity` |
| `leyyo.orm.mikroorm.no-primary-key` | an entity class without `@PrimaryKey`                 |
| `leyyo.orm.mikroorm.no-entities`    | `.entities()` without an entity                       |
| `leyyo.orm.mikroorm.unknown-type`   | `.configure(...)` with a type that is not supported   |
| `leyyo.orm.mikroorm.missing-driver` | the type's SQL driver package is not installed        |
| `leyyo.orm.ambiguous-share`         | several attached connections have the parameters      |
| `leyyo.orm.not-resolved`            | `native` or `fork()` before bootstrap                 |
