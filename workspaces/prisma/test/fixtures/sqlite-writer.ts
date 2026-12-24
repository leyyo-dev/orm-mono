// A process that raises a counter in a SQLite file with Prisma (orm-t249).
import { OrmPrisma } from '@leyyo/orm-prisma';
import { sqliteWriter } from '../../../../test/sqlite-writers.ts';
import { PrismaClient } from '../fixture/client-sqlite/client.ts';

let item: OrmPrisma;

await sqliteWriter({
  open: async (file) => {
    item = OrmPrisma.create().configure('sqlite', { file }).client(PrismaClient).attach();
    await item.resolve();
  },
  transaction: (work) =>
    (item.native as unknown as PrismaClient).$transaction(
      (tx) =>
        work({
          read: (text) => tx.$queryRawUnsafe(text),
          write: (text) => tx.$executeRawUnsafe(text),
        }),
      { maxWait: 20_000, timeout: 20_000 },
    ),
  close: () => item.close(),
});
