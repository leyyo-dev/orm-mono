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

# @leyyo/orm

The base of the ORM adapters of leyyo/orm-mono. Applications do not use it directly; they install
an adapter (`@leyyo/orm-prisma`, ...), which builds on it.

- `createOrmPool<T>(kind)`: the named pool of an adapter's instances: `get(name?)` (a
  `DeveloperError` `leyyo.orm.not-found` when missing), `find(name?)`, `list()`, `$testReset()`.
  Names are kebab-case and unique within the pool; `main` when none is given.
- `OrmSetup<T>`: the base of every adapter's setup. Each setup method is called once
  (`leyyo.orm.repeated-option`), required ones are checked at `.attach()`
  (`leyyo.orm.missing-options`), a setup is attached once (`leyyo.orm.attached`), and a setup
  never attached is attached at the start.

- `ormShare.find(own, attached, { kind, name })`: the attached connection of a leyyo data source
  (`sqls`, `documents`) with the same driver and parameters as a connection the adapter built,
  which the adapter shares instead of opening its own (`dsr.5.5`); `leyyo.orm.ambiguous-share` when
  several match.
- `ormModel.fields(Class)`: the `@Field`s of a DTO class as models the Mongoose, TypeORM and
  MikroORM adapters build their schemas from: the kind (`string`, `integer`, `date`, `array`,
  `map`, `embedded`, ...), whether it is required or nullable, the values of a literal union, the
  item of a collection or map, the class of an embedded DTO and the limits of its validators
  (`minLength`, `maxLength`, `minimum`, `maximum`, `pattern`, read from their JSON Schema parts).
- `@InPair(key)`, `@Search(level, { type? })`, `@SearchIndex(name)` and `OrmListing`: the pairs of a
  model (`{ id, name, icon, color, bgColor, url }` of `@leyyo/entity-types`) and its search index
  in an engine of `@leyyo/search`: the index spec and documents, `pairs` (a page in the shape of
  the list endpoints; a query goes to the index), `pairsOf`, `search`, `reindex`. An adapter makes
  one per model with its rows and keeps the index current from its write hooks. `pairsOf` leaves
  out the ids the key cannot hold (`OrmIdType`: `number`, `bigint`, `uuid`, `object-id`; by the
  `@Field` of the id, or what the adapter knows), so they never reach the database.
  `ormSearchEngines.resolve(ref)` finds an engine by name or takes it as it is.
- `OrmListing.keepIndexed(work)`: an index write that follows a database write; a failure of the
  engine is logged, never thrown to the writer (whose row is written already and who would write
  it twice on a retry). There is no outbox: `reindex` brings a missed write back. The adapters
  index after the commit where the ORM tells it (TypeORM's `afterTransactionCommit`, Sequelize's
  `transaction.afterCommit`, Prisma's `$transaction`); MikroORM and Mongoose index inside the
  transaction, so a rolled-back row may reach the index, where reads leave it out.
- `ormErrorMapper.map(e, classes, database?)`: the error class of leyyo for an error of an ORM
  (`OrmErrorKind`: `duplicate`, `integrity`, `deadlock`, `unavailable`, `timeout`), from the codes
  and classes the ORMs give (Prisma's `P2002`, Sequelize's and MikroORM's classes, MongoDB's
  `11000`, better-sqlite3's codes), else from the library error inside the ORM's error, mapped by
  the leyyo connection (`SqlBase.mapError`); other errors stay as they are. `sqlClassesOf(sql)`
  takes the newest classes of the installed `@leyyo/sql` (`SqlDuplicateError`, else
  `SqlConstraintError`). Each adapter has `mapError(e)`.
- The metric types an adapter's metrics take from `@leyyo/app-infra` (`OrmMetricFactory`).
- What the adapters share instead of copying it (`mon.3.11`): `ormRelational.create(...)` makes
  the decorators of the TypeORM and MikroORM adapters (entity, `@PrimaryKey`, `@Index`, the four
  relations, the ORM's own field options) under each adapter's names (`leyyo.orm.TypeormEntity`)
  and their reader (`typeormMeta`); `ormInject.create(prefix, pool)` makes `@Inject{Adapter}`;
  `ormHost.open(...)` / `.close(...)` are the bootstrap and shutdown of the hosts;
  `ormSqlType.entryOf(...)` and `.build(...)` are `.configure(type)` of the SQL adapters
  (`leyyo.orm.{kind}.unknown-type`, `.missing-driver`).
- The literals the adapters share: `OrmOnDelete` (`CASCADE`, `SET NULL`, `RESTRICT`, `NO ACTION`,
  SQL's referential actions in their own form, the leyyo `lit.2.1`; MikroORM gets them in lower
  case) and `OrmRelationKind` (`many-to-one`, ...), with their texts.
