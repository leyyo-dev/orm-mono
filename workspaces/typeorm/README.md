<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░█████████████
░██    ░██░███    ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
 ░███████ ░██     ░██   ░██   ░██

   ░██
   ░██
░████████░██    ░██░████████  ░███████  ░███████ ░██░████░█████████████
   ░██   ░██    ░██░██    ░██░██    ░██░██    ░██░███    ░██   ░██   ░██
   ░██   ░██    ░██░██    ░██░█████████░██    ░██░██     ░██   ░██   ░██
   ░██   ░██   ░███░███   ░██░██       ░██    ░██░██     ░██   ░██   ░██
    ░████ ░█████░██░██░█████  ░███████  ░███████ ░██     ░██   ░██   ░██
                ░██░██
          ░███████ ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/orm-typeorm

TypeORM with entities built from the `@Field`s of a DTO class, through TypeORM's `EntitySchema`:
TypeORM's own decorators (`@Entity`, `@Column`) need legacy decorators and `reflect-metadata`, which
a Leyyo project never turns on, so they are never used. The connection's settings are the ones of
the type's SQL driver (`@leyyo/sql-postgres`: its config or the options given); TypeORM opens a
pool of its own, since it takes no outside pool.

## Setup

```bash
npm install @leyyo/core @leyyo/orm @leyyo/orm-typeorm @leyyo/sql @leyyo/sql-postgres
```

TypeORM comes with this package; import it from here (`import { typeorm } from
'@leyyo/orm-typeorm'`), never from `typeorm`.

```ts
import { Field } from '@leyyo/core';
import { Index, ManyToOne, OrmTypeorm, PrimaryKey, TypeormEntity } from '@leyyo/orm-typeorm';
import { MaxLength } from '@leyyo/rule-validator';

@TypeormEntity('notes')
@Index({ fields: ['status', 'createdAt'] })
export class Note {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(100) title!: string;
  @Field("'draft' | 'sent'") status!: 'draft' | 'sent';
  @Field('unknown') @ManyToOne(() => User, { inverse: 'notes' }) author!: User;
}

// The connection's settings come from SQL_POSTGRES_* (a name adds itself: SQL_POSTGRES_REPORTS_*).
OrmTypeorm.create().configure('postgres').entities(Note, User).attach();
```

| Method                       | Required | What it takes                                                           |
| ---------------------------- | -------- | ----------------------------------------------------------------------- |
| `.configure(type, options?)` | yes      | the type (`postgres`) and the options of its SQL driver, or none        |
| `.entities(...)`             | yes      | classes with `@TypeormEntity`, or `EntitySchema`s written by hand       |
| `.schema(hook)`              | no       | `(options, cls) => options`: changes an entity schema before it is made |
| `.native(options)`           | no       | TypeORM's own options: `synchronize`, `logging`, `subscribers`, ...     |

## From `@Field` to the columns (PostgreSQL)

| `@Field` and validators                   | Column                                  |
| ----------------------------------------- | --------------------------------------- |
| `text`, `string`                          | `text`; with `@MaxLength`, `varchar(n)` |
| a union of literals (`'draft' \| 'sent'`) | `varchar` with `enum`                   |
| `integer`, `number`                       | `integer`, `double precision`           |
| `bigint`                                  | `bigint`, read back as a `bigint`       |
| `boolean`, `date`                         | `boolean`, `timestamptz`                |
| `List<T>`, `T[]` of scalars               | a PostgreSQL array                      |
| a DTO class, a map, `object`, `unknown`   | `jsonb`                                 |

A field without `undefined` or `null` in its type is not nullable. The table is the class name in
snake_case unless `@TypeormEntity` names it.

| Decorator                                              | What it adds                                                                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `@TypeormEntity(table?, { schema, name })`             | the entity: its table, database schema and name                                               |
| `@PrimaryKey({ generated })`                           | the primary key; `increment` or `uuid` when the database makes it                             |
| `@Index({ isUnique, name })`                           | an index of a field; on the class with `fields`, a compound one                               |
| `@ManyToOne`, `@OneToOne`, `@OneToMany`, `@ManyToMany` | a relation (`inverse`, `onDelete`, `isEager`, `isCascade`, `isOwner`); the field is no column |
| `@Column({ ... })`                                     | TypeORM's own options of the column; they win                                                 |

Entity listeners (`@BeforeInsert`) exist only as TypeORM decorators; use subscribers instead,
given with `.native({ subscribers: [...] })` (`listenTo()` may return the entity class).

## Use

```ts
import { Injectable } from '@leyyo/core';
import { InjectTypeorm, type OrmTypeorm } from '@leyyo/orm-typeorm';

@Injectable()
export class NoteService {
  @InjectTypeorm() accessor db!: OrmTypeorm;

  find(id: number) {
    return this.db.repository(Note).findOne({ where: { id }, relations: { author: true } });
  }
}
```

`repository(Class | name)` is TypeORM's repository; `native` the data source, open after bootstrap.

## Lifecycle and health

`OrmTypeormHost` joins the application on import: it opens every data source at bootstrap and
destroys them at shutdown. With `@leyyo/app-infra` imported, every instance gets a non-critical
health check, `orm-typeorm-<name>` (`SELECT 1`). Metrics are not measured yet (`docs/todo.md`).

## Errors

| Key                                | When                                                 |
| ---------------------------------- | ---------------------------------------------------- |
| `leyyo.orm.typeorm.not-an-entity`  | a class of `.entities(...)` without `@TypeormEntity` |
| `leyyo.orm.typeorm.no-primary-key` | an entity class without `@PrimaryKey`                |
| `leyyo.orm.typeorm.no-entities`    | `.entities()` without an entity                      |
| `leyyo.orm.typeorm.unknown-type`   | `.configure(...)` with a type that is not supported  |
| `leyyo.orm.typeorm.missing-driver` | the type's SQL driver package is not installed       |
| `leyyo.orm.not-resolved`           | `native` or `repository(...)` read before bootstrap  |
