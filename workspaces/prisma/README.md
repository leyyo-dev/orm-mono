<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░█████████████
░██    ░██░███    ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
 ░███████ ░██     ░██   ░██   ░██

                  ░██

░████████ ░██░████░██ ░███████ ░█████████████  ░██████
░██    ░██░███    ░██░██       ░██   ░██   ░██      ░██
░██    ░██░██     ░██ ░███████ ░██   ░██   ░██ ░███████
░███   ░██░██     ░██       ░██░██   ░██   ░██░██   ░██
░██░█████ ░██     ░██ ░███████ ░██   ░██   ░██ ░█████░██
░██
░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/orm-prisma

Prisma on a SQL connection of the Leyyo SQL base. The connection is opened with the SQL driver of
the type (`@leyyo/sql-postgres`), with its config and checks; when the application has attached a
connection of that driver with the same parameters, Prisma shares its pool instead of opening one
(`dsr.5.5`). The client runs on the pool through Prisma's driver adapter (`@prisma/adapter-pg`).

## Setup

```bash
npm install @leyyo/core @leyyo/orm @leyyo/orm-prisma @leyyo/sql @leyyo/sql-postgres
npm install --save-dev prisma@7.10.1
```

The `prisma` CLI and `@prisma/client` (installed by this package) must have the same version. The
schema uses the `prisma-client` generator; the client class it generates is given to the setup:

```prisma
generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "postgresql"
}
```

```ts
import { OrmPrisma } from '@leyyo/orm-prisma';
import { PrismaClient } from './generated/prisma/client.ts';

// The connection's settings come from SQL_POSTGRES_* (a name adds itself: SQL_POSTGRES_REPORTS_*).
OrmPrisma.create().configure('postgres').client(PrismaClient).attach();

// Or the options of the SQL driver, without the environment.
OrmPrisma.create('reports')
  .configure('postgres', { host, database, user, password })
  .client(PrismaClient)
  .native({ log: ['warn', 'error'] })
  .attach();
```

| Method                       | Required | What it takes                                                      |
| ---------------------------- | -------- | ------------------------------------------------------------------ |
| `.configure(type, options?)` | yes      | the type (`postgres`) and the options of its SQL driver, or none   |
| `.client(PrismaClient)`      | yes      | the client class Prisma generated for the application              |
| `.native(options)`           | no       | the client's own options (`log`, `errorFormat`, ...), no `adapter` |

## Use

```ts
import { Injectable } from '@leyyo/core';
import { InjectPrisma, type OrmPrisma } from '@leyyo/orm-prisma';
import type { PrismaClient } from './generated/prisma/client.ts';

@Injectable()
export class NoteService {
  @InjectPrisma() accessor db!: OrmPrisma<PrismaClient>;

  find(id: number) {
    return this.db.native.note.findUnique({ where: { id } });
  }
}
```

`prismas.get(name?)` reads an instance outside DI. `native` is the client, created on first use
after bootstrap; `database` is the SQL connection, `isOwned` tells whether the instance opened it.

## Lifecycle, health and metrics

`OrmPrismaHost` joins the application on import: at bootstrap it opens or shares every instance's
connection, at shutdown it disconnects the clients and closes the connections the instances own;
a shared connection closes with its own lifecycle. With `@leyyo/app-infra` imported, an instance
that owns its connection gets a non-critical health check, `orm-prisma-<name>`; a shared one has
the `sql-<name>` check of its driver. The operations of every client are measured through a query
hook of Prisma (`$extends`); `connection` is the instance's name, `model` the model or `raw` for
`$queryRaw`, `$executeRaw` and the like:

| Metric                              | Type      | Labels                                       |
| ----------------------------------- | --------- | -------------------------------------------- |
| `prisma_operations_total`           | counter   | `connection`, `model`, `operation`, `result` |
| `prisma_operation_duration_seconds` | histogram | `connection`, `model`, `operation`           |

## Errors

| Key                                | When                                                        |
| ---------------------------------- | ----------------------------------------------------------- |
| `leyyo.orm.prisma.unknown-type`    | `.configure(...)` with a type that is not supported         |
| `leyyo.orm.prisma.reserved-option` | `.native(...)` with `adapter`                               |
| `leyyo.orm.prisma.missing-driver`  | the type's SQL driver package is not installed              |
| `leyyo.orm.ambiguous-share`        | several attached connections have the instance's parameters |
| `leyyo.orm.not-resolved`           | `native` or `database` read before bootstrap                |
