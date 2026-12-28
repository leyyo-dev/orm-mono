# Changelog

## 2.0.38 (2026-12-28)

the SQLite lock tests wait for the processes they start to end

## 2.0.37 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.36 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.35 (2026-12-25)

orm: time limits, locks and transactions of the adapters

## 2.0.34 (2026-12-24)

SQLite in the ORMs: a second copy of the library on one file is refused, Sequelize opens read-only, TypeORM runs a migration once in several processes (common-2070)

## 2.0.33 (2026-12-24)

SQLite: the transactions of Drizzle, MikroORM, Prisma, Sequelize and TypeORM start with the write lock, so a write after a read never fails for another process; busyTimeoutMs reaches every ORM (common-2070)

## 2.0.32 (2026-12-23)

tests: suites against real servers record their run with vitestKit.useRealRun (site-33)

## 2.0.31 (2026-12-23)

orm-mikroorm: MikroORM joins an open transaction of the connection on PostgreSQL, MySQL and SQLite; its own transaction inside it is a savepoint (orm-242)

## 2.0.30 (2026-12-23)

docs: which ORM adapters join a transaction of the leyyo connection, and what the others do (orm-4)

## 2.0.29 (2026-12-19)

orm: Oracle in orm-mikroorm; Drizzle joins an open transaction on SQLite (orm-1, orm-4)

## 2.0.28 (2026-12-18)

orm: SQL Server metrics in mikroorm (orm-1)

## 2.0.27 (2026-12-16)

SQL adapters: mapped errors carry connection and driver (dsr.10.4, sql-384)

## 2.0.26 (2026-12-14)

Raise the @leyyo/orm floor of drizzle, mikroorm and mongoose to what they import
