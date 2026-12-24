// A process that raises a counter in a SQLite file with Drizzle (orm-t247).
import { drizzle, OrmDrizzle } from '@leyyo/orm-drizzle';
import { sqliteWriter } from '../../../../test/sqlite-writers.ts';

const { sql } = drizzle;
let item: OrmDrizzle<Record<string, unknown>, 'sqlite'>;

await sqliteWriter({
  open: async (file) => {
    item = OrmDrizzle.create().configure('sqlite', { file }).schema({}).attach();
    await item.resolve();
  },
  transaction: (work) =>
    item.native.transaction((tx) =>
      work({
        read: async (text) => {
          const rows = await tx.all<[number]>(sql.raw(text));
          return rows.map(([n]) => ({ n }));
        },
        write: (text) => tx.run(sql.raw(text)),
      }),
    ),
  close: () => item.close(),
});
