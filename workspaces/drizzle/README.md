<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░█████████████
░██    ░██░███    ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
 ░███████ ░██     ░██   ░██   ░██

       ░██        ░██                    ░██
       ░██                               ░██
 ░████████░██░████░██░█████████░█████████░██ ░███████
░██    ░██░███    ░██     ░███      ░███ ░██░██    ░██
░██    ░██░██     ░██   ░███      ░███   ░██░█████████
░██   ░███░██     ░██ ░███      ░███     ░██░██
 ░█████░██░██     ░██░█████████░█████████░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/orm-drizzle

Drizzle on a SQL connection of the Leyyo SQL base. Drizzle's schema stays what it is: tables
written in TypeScript, which type every query. The connection is opened with the type's SQL driver
(`@leyyo/sql-postgres`), with its config and checks; an attached connection with the same
parameters is shared (`dsr.5.5`) and Drizzle runs on its pool.

## Setup

```bash
npm install @leyyo/core @leyyo/orm @leyyo/orm-drizzle @leyyo/sql @leyyo/sql-postgres
```

Drizzle comes with this package; import it from here: `drizzle` (operators and helpers of
`drizzle-orm`) and `pg` (the columns and tables of `drizzle-orm/pg-core`).

```ts
import { OrmDrizzle, pg } from '@leyyo/orm-drizzle';

export const notes = pg.pgTable('notes', {
  id: pg.serial().primaryKey(),
  title: pg.text().notNull(),
});

// The connection's settings come from SQL_POSTGRES_* (a name adds itself: SQL_POSTGRES_REPORTS_*).
OrmDrizzle.create().configure('postgres').schema({ notes }).attach();
```

| Method                       | Required | What it takes                                                          |
| ---------------------------- | -------- | ---------------------------------------------------------------------- |
| `.configure(type, options?)` | yes      | the type (`postgres`) and the options of its SQL driver, or none       |
| `.schema(schema)`            | yes      | the tables and relations; `native` is typed by them                    |
| `.native(options)`           | no       | Drizzle's own options (`logger`, `casing`, ...)                        |
| `.listings(listings)`        | no       | the pairs and search fields of the tables, by their name in the schema |
| `.search(engine?)`           | no       | the engine of `@leyyo/search` for pairs and search                     |

## Use

```ts
@Injectable()
export class NoteService {
  @InjectDrizzle() accessor db!: OrmDrizzle<typeof schema>;

  find(id: number) {
    return this.db.native.query.notes.findFirst({ where: drizzle.eq(notes.id, id) });
  }
}
```

## Pairs and search

Tables are not DTO classes, so their pairs and search fields are given in the setup, as for
Prisma: `.listings({ notes: { pair: { name: 'title' }, search: { title: 'high' }, low: ['body'],
idType: 'number' } })`, then `pairs`, `pairsOf`, `search` and `reindex` on the instance.
**Drizzle has no hooks**, so nothing is indexed by itself: after a write, hand the rows to
`written(table, rows)` (`.returning()` gives them) and the ids of deleted rows to
`removed(table, ids)`, or run `reindex(table)`.

## Lifecycle and health

`OrmDrizzleHost` opens or shares every instance's connection at bootstrap and closes the owned
ones at shutdown. With `@leyyo/app-infra` imported, an instance that owns its connection gets a
non-critical health check, `orm-drizzle-<name>`. Metrics are not measured (Drizzle has no query
hook; its `logger` sees the statements without their duration).

## Errors

| Key                                 | When                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| `leyyo.orm.drizzle.unknown-type`    | `.configure(...)` with a type that is not supported                            |
| `leyyo.orm.drizzle.unknown-listing` | `listing(...)`, `pairs(...)` of a table without `.listings(...)`               |
| `leyyo.orm.drizzle.unknown-table`   | a listing of a key that is not a table of the schema, or without its id column |
| `leyyo.orm.drizzle.missing-driver`  | the type's SQL driver package is not installed                                 |
| `leyyo.orm.ambiguous-share`         | several attached connections have the parameters                               |
| `leyyo.orm.not-resolved`            | `native` or `database` before bootstrap                                        |
