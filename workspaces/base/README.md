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
  never attached stops the start (`leyyo.orm.not-attached`).

Later it also holds the reader of the `@Field` metadata of `@leyyo/core` that the Mongoose,
TypeORM and MikroORM adapters build their schemas from.
