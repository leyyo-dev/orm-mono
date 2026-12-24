# Use cases

The reasons behind the features of leyyo/orm-mono, written down so the examples, the tutorials and
the getting-started guide (Phase 6 of `todo.md` in leyyo/common-mono) can tell the story behind
each API. One section per feature: the situation a team meets, what a NestJS team does about it
today, what Leyyo offers, and what it brings. The decisions are in leyyo/common-mono's
`docs/orm-adapters.md` (2026-11-08).

## Keep your ORM when you move to Leyyo (2026-11-08)

**Situation.** A NestJS team wants to move to Leyyo, but its data layer is Prisma, TypeORM or
Mongoose, with years of queries and migrations. Rewriting the data layer and the framework at the
same time is the kind of move nobody approves.

**In NestJS.** `@nestjs/typeorm`, `@nestjs/mongoose`, `@nestjs/sequelize` and the community's
`nestjs-prisma` and MikroORM module are thin: a module with `forRoot`, the connection opened and
closed, and DI tokens (`@InjectRepository`, `@InjectModel`). They work well, and the ORMs bring
migrations, relations, typed queries and, in MikroORM, a unit of work.

**What Leyyo offers.** The same thin adapters for Prisma, TypeORM, Mongoose, MikroORM, Drizzle and
Sequelize, in the data-source pattern of Leyyo: a named instance, `.configure()`, `.native()`,
`.attach()`, opened and closed by the lifecycle, injected with `@Inject{Adapter}`.

```ts
OrmPrisma.create().configure('postgres').client(PrismaClient).attach();

@Injectable()
export class NoteService {
  @InjectPrisma()
  accessor db!: OrmPrisma<PrismaClient>;

  find(id: number) {
    return this.db.native.note.findUnique({ where: { id } });
  }
}
```

**What it brings.**

- The framework moves first; the data layer stays and moves to leyyo/entity-mono later, if ever.
- The ORM's migrations, relations and typed queries are used as they are.
- On SQLite two libraries that each bring their own SQLite are refused on one file in a process, before
  they damage it, and processes that start together with TypeORM's `migrationsRun` run a migration
  once (orm-t252, orm-t253, orm-t254, orm-t256). In NestJS the first shows as a corrupt file and the
  second as a failed start.
- The connection settings come from the Leyyo SQL or MongoDB driver's config (`SQL_POSTGRES_*`,
  `DOCUMENT_MONGODB_*`), with its checks.

**Why it is shaped this way.** The adapters stay thin on purpose: they must not grow into a
second ORM next to Leyyo's own data layer (sql-mono, document-mono, entity-mono).

**orm-u7**

## One `@Field` class drives the schemas of five ORMs (2026-11-08)

**Situation.** Leyyo uses standard (TC39) decorators. TypeORM's `@Entity` and `@Column`,
Typegoose and the `@Prop` of `@nestjs/mongoose` need legacy decorators and `reflect-metadata`, and
one TypeScript build cannot have both. On top of that, the DTO and the model describe the same
fields twice.

**In NestJS.** Legacy decorators are the default, so the question does not come up; but a class
is written once as a DTO (`class-validator`) and again as a model (TypeORM, Mongoose schema), or
tools such as `@nestjs/swagger` mapped types bridge them partly.

**What Leyyo offers.** The adapters of TypeORM (through `EntitySchema`), Mongoose, MikroORM,
Sequelize and Drizzle build the ORM's schema from the `@Field`s and validators of one class;
storage-only facts get small decorators named after the technology.

```ts
@TypeormEntity('notes')
@Index({ fields: ['status', 'createdAt'] })
export class Note {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(100)
  title!: string;
  @Field("'draft' | 'sent'")
  status!: 'draft' | 'sent';
}

OrmTypeorm.create().configure('postgres').entities(Note).attach();
```

**What it brings.**

- One class is the DTO, the validation and the model; `@MaxLength(100)` becomes `varchar(100)`.
- Column types follow the database (`text`, `nvarchar(MAX)`, `nvarchar2(2000)` for the same
  field on PostgreSQL, SQL Server and Oracle).
- Escape hatches stay: `@Column`, `@Prop`, hand-written `EntitySchema` or Mongoose `Schema`, and a
  `.schema(hook)` callback for hooks and plugins.

**Why it is shaped this way.** Prisma keeps its own `schema.prisma` and generated client, and
Drizzle's own typed tables remain the typed way (`drizzleTables.of` gives an untyped table from a
class). The entity-mono decorators are not reused: `@Relation` there embeds a ref, while in an
ORM a relation is a foreign key and a join.

**orm-u8**

## One connection pool shared with the Leyyo driver (2026-11-08)

**Situation.** A service uses the Leyyo PostgreSQL driver for its own queries and Prisma for the
rest. Two pools to the same database double the connections, the health checks and the config.

**In NestJS.** Each ORM module opens its own pool; sharing one between a query builder and an ORM
is hand work, when the ORM allows it at all.

**What Leyyo offers.** When a Leyyo connection with the same driver and parameters is attached,
the adapter shares it (`ormShare.find`): Prisma runs on the pool of `@leyyo/sql-postgres` through
`@prisma/adapter-pg`, Mongoose on the client of `@leyyo/document-mongodb` (`setClient`), MikroORM
on the pool through a Kysely dialect. TypeORM takes no outside pool and opens its own. Mongoose
opens a shared store that has not opened yet (a document store opens on its first call), and still
leaves it to its host.

**What it brings.**

- One pool, one health check and one set of metrics per database.
- The connection belongs to the Leyyo driver; the adapter never closes it.

**orm-u9** orm-t199

## ORM errors as Leyyo error classes

**Situation.** A duplicate key is `P2002` in Prisma, a `UniqueConstraintError` in Sequelize, code
`11000` in MongoDB. A front end and an error handler should not learn every ORM's codes.

**In NestJS.** An exception filter per ORM maps the errors by hand (Prisma's `P2002` to a 409 is a
common snippet).

**What Leyyo offers.** `ormErrorMapper` maps the errors of every ORM to the error classes of
leyyo (`OrmErrorKind`: `duplicate`, `integrity`, `deadlock`, `unavailable`, `timeout`); each
adapter has `mapError(e)`. Prisma's operations are mapped already by the adapter's query hook (a
taken key is `SqlDuplicateError`, 409, not `P2002` answered as a 500); where an ORM gives no such
hook (Mongoose, MikroORM, Drizzle), the application calls it.

```ts
try {
  await this.db.model(Note).create(input);
} catch (e) {
  throw this.db.mapError(e); // a leyyo error for code 11000; other errors stay as they are
}
```

**What it brings.**

- The same error class for a duplicate on Prisma, Sequelize, MikroORM, Mongoose and SQLite.
- Handlers recognize errors by their class, as in every other Leyyo library.

**orm-u10**

## Lookups and search on any ORM (2026-11-08)

**Situation.** Combo boxes and auto-suggest need the same `{ id, name }` lookups and the same search
as entities of leyyo/entity-mono, but this service's data lives in TypeORM or Prisma.

**In NestJS.** A lookup route per model and a hand-written sync to Elasticsearch
(`@nestjs/elasticsearch`) from service code.

**What Leyyo offers.** `@InLookup`, `@Search('high' | 'middle')` and `@SearchIndex` of `@leyyo/orm`
on class-based models, or `.listings({...})` in the setup for Prisma and Drizzle; the adapter keeps
an engine of `@leyyo/search` current from the ORM's write hooks and answers `lookups`, `lookupsOf`,
`search` and `reindex`.

```ts
OrmTypeorm.create().configure('postgres').entities(Note).search().attach();

await db.lookups(Note, { query: 'apple', offset: 0, limit: 20 }); // { items: DisplayLookup[], pagination }
```

**What it brings.**

- The front end's lookup pool works the same for ORM models and entities.
- TypeORM and Sequelize index after the commit; a failure of the engine is logged, never thrown
  to the writer, and `reindex` brings a missed write back.
- The adapters' hosts start after `SearchHost` and stop before it, so the engine needs neither
  `.attach()` nor a `connect()` by hand, whatever the order of the imports or of the classes.

**Why it is shaped this way.** There is no outbox here, so delivery is best effort: Drizzle has no
hooks (the application hands written rows to `written`), bulk writes are not seen, and MikroORM
and Mongoose index inside the transaction. Refs are not offered; they belong to
leyyo/entity-mono.

**orm-u11** orm-t200, orm-t201

## Health, optional connections and metrics

**Situation.** An ORM connection that cannot open should stop the start, unless it is optional;
`/infra/ready` should show it; operations per model should be measured.

**In NestJS.** `@nestjs/terminus` has indicators for TypeORM, Mongoose, Sequelize, MikroORM and
Prisma; metrics are added by hand or with `@willsoto/nestjs-prometheus`.

**What Leyyo offers.** Every adapter instance is a connection of `@leyyo/core`: a required one
stops the start, an `.optional()` one is retried in the background and fails with
`OrmUnavailableError` (503); each adapter counts its operations and their durations
(`prisma_operations_total`, `sequelize_queries_total`, ...).

**What it brings.**

- Health and metrics without wiring, the same as for the Leyyo drivers.

**orm-u12**

## MikroORM on SQL Server metrics (2026-12-18) and Oracle (2026-12-19)

MikroORM runs on PostgreSQL, MySQL, SQL Server, Oracle and SQLite. SQL Server's queries run on
MikroORM's own pool; since 2026-12-18 they are measured through MikroORM's logger, which sees every
query with its time and level, like the queries of the shared types on their Kysely connection.

**Situation.** A team with an Oracle database wants MikroORM's unit of work on it, with the same
setup, settings, health check and metrics as on the other databases.

**What Leyyo offers.** `OrmMikroorm.create().configure('oracle')` reads the settings of
`@leyyo/sql-oracle` (`SQL_ORACLE_*`: the service as `database`, TLS as the leyyo drivers decide it,
the time limits) and opens MikroORM's own node-oracledb pool with them, in the schema of the user;
MikroORM's Oracle connection sets the schema of every session itself, so it takes no outside pool.
`@mikro-orm/oracledb` has stable releases in the 7.2 line the adapter runs on.

**What it brings.**

- One set of keys for the leyyo driver and MikroORM on the same Oracle database.
- The health check and the query metrics of the other types, with nothing to wire.

**orm-u13** orm-t222, orm-t223, orm-t224

## Drizzle's writes in a `@Transactional` method, on SQLite (2026-12-19)

**Situation.** A service method marked `@Transactional` of `@leyyo/sql` writes one row through the
connection and one through Drizzle; both must be kept or neither.

**In NestJS.** `@nestjs-cls/transactional` has an adapter per library; the code reads the
transaction from `txHost.tx` instead of the injected database.

**What Leyyo offers.** On SQLite, where the transaction holds the one connection, the statements of
the Drizzle instance on that connection run in it: nothing to pass, and `native` stays the object
the code uses. A Drizzle transaction inside is a savepoint of it. Before, such a statement was
refused (`leyyo.sql.sqlite.statement-in-transaction`).

**What it does not bring.** TypeORM, and Prisma on MySQL, SQL Server and SQLite, run on a pool of
their own, which no transaction of a leyyo connection can cover.

**orm-u228** orm-t225, orm-t226, orm-t227

## Drizzle's writes in a `@Transactional` method, on PostgreSQL and MySQL (2026-12-20)

**Situation.** The same service method as above, on a pooled database: the transaction holds one
client of the pool, and Drizzle takes its own client for every statement.

**In NestJS.** `@nestjs-cls/transactional` with its Drizzle adapter; the code reads `txHost.tx`
instead of the injected database.

**What Leyyo offers.** The pool Drizzle gets follows the open transaction of the running call: a
statement runs on the client the transaction holds (`database.activeNative()`), and on the pool
outside one. `native` stays the object the code uses. A Drizzle transaction inside is a savepoint of
the open one; outside one it is Drizzle's own.

**What it does not bring.** The isolation and access mode a nested Drizzle transaction asks for:
those of the open transaction stay.

**orm-u238** orm-t229, orm-t230, orm-t231, orm-t232, orm-t233

## Prisma's writes in a `@Transactional` method, on PostgreSQL (2026-12-23)

**Situation.** The same service method through Prisma: one row through the connection, one through
the Prisma client that shares its pool.

**In NestJS.** `@nestjs-cls/transactional` with its Prisma adapter; the code reads `txHost.tx`
instead of the injected client.

**What Leyyo offers.** The pool Prisma's pg adapter gets follows the open transaction of the running
call, so the injected client stays the object the code uses. A `$transaction` inside is a savepoint
of the open one; outside one it is Prisma's own.

**What it does not bring.** The isolation level of a nested `$transaction`; the other database
types of Prisma, which run on a pool of their own.

**orm-u241** orm-t239, orm-t240

## MikroORM's flush in a `@Transactional` method (2026-12-23)

**Situation.** A service method writes one row through the connection and one entity through
MikroORM, and both must stay or go together.

**In NestJS.** MikroORM's own `@Transactional()` covers the entity manager only; a second client on
the same database needs `em.getConnection()` passed around, or `@nestjs-cls/transactional`.

**What Leyyo offers.** On the types where MikroORM shares the leyyo connection (PostgreSQL, MySQL,
SQLite) its Kysely dialect follows the open transaction of the running call: a `flush()` and
`em.transactional(...)` inside become savepoints of it.

**What it does not bring.** SQL Server and Oracle, where MikroORM opens a pool of its own; the
isolation level of a nested transaction.

**orm-u246** orm-t243, orm-t244, orm-t245

## "This e-mail is taken" as the error of its field, through any ORM (2026-11-26)

**Situation.** A sign-up through Prisma, TypeORM, Sequelize, MikroORM, Drizzle or Mongoose must
say "this e-mail is already taken" under the e-mail field. Each ORM reports the clash its own way:
Prisma's `P2002` with `meta.target`, Sequelize's `UniqueConstraintError` with `fields` (values
included), TypeORM's `QueryFailedError` around the driver's error, MongoDB's 11000 with
`keyPattern` and `keyValue`.

**In NestJS.** An async class-validator constraint (`@IsEmailUnique()`) queries the repository
before the handler; it needs `useContainer(...)` and an `@Injectable()` constraint (nest#528), races
with a parallel sign-up and tells strangers which addresses have accounts. The clash that still
comes is parsed per ORM in an exception filter.

**What Leyyo offers.** `ormErrorMapper` turns the taken key of every ORM into the duplicate class of
leyyo (`SqlDuplicateError`, `DocumentExistsError`, 409) with its `table` and `fields`, never the
values; the service maps it to its own error of the field, which a front end shows under that
field. Field rules stay synchronous and pure (rule-mono's `CONTRIBUTING.md`).

**What it brings.**

- One check for six ORMs: `e.fields.includes('email')`.
- No race, no query before the write, no account enumeration, no value in a log line.

**orm-u197** orm-t194, orm-t120, orm-t145

## At parity with NestJS

- Opening, closing and injecting the ORM: the Nest modules of TypeORM, Mongoose, Sequelize,
  MikroORM and Prisma do the same.
- Migrations, relations, typed queries and unit of work: they are the ORMs' own and are used
  unchanged.

**orm-u14**
