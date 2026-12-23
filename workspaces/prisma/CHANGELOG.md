# Changelog

## 2.0.26 (2026-12-23)

tests: suites against real servers record their run with vitestKit.useRealRun (site-33)

## 2.0.25 (2026-12-23)

orm-prisma: Prisma joins an open transaction of the connection on PostgreSQL; its $transaction inside it is a savepoint (orm-4)

## 2.0.24 (2026-12-16)

SQL adapters: mapped errors carry connection and driver (dsr.10.4, sql-384)
