import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { testMatch } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import { OrmPrisma, prismas } from '@leyyo/orm-prisma';
import { SqlTimeoutError } from '@leyyo/sql';
import { PrismaClient } from './fixture/client-sqlite/client.ts';
import { sqliteWriters, whileSqliteLocked } from '../../../test/sqlite-writers.ts';

const WRITER = fileURLToPath(new URL('fixtures/sqlite-writer.ts', import.meta.url));
/** What each of the three processes reports, and the counter they raised: no update is lost. */
const ALL_WRITTEN = {
  reports: Array.from({ length: 3 }, () => ({ written: 10, locked: 0 })),
  counter: 30,
};

afterEach(() => {
  prismas.$testReset();
});

describe('SQLite with several processes on one file', () => {
  test('[orm-t249] a transaction takes the write lock when it starts, so processes that read before they write lose no update; one that cannot start leaves the connection free', async () => {
    const file = vitestKit.tempFolder({}).pathOf('lock.db');
    testMatch.same(await sqliteWriters(WRITER, file), ALL_WRITTEN);

    const open = async (name: string, options: object): Promise<PrismaClient> => {
      const item = OrmPrisma.create(name)
        .configure('sqlite', { file, ...options })
        .client(PrismaClient)
        .attach();
      await item.resolve();
      return item.native;
    };
    const timeoutOf = async (client: PrismaClient): Promise<number> => {
      const [row] = await client.$queryRawUnsafe<{ timeout: bigint }[]>('PRAGMA busy_timeout');
      return Number(row?.timeout);
    };
    const read = (client: PrismaClient): Promise<{ n: number | bigint }[]> =>
      client.$transaction((tx) => tx.$queryRawUnsafe('SELECT n FROM counter'));
    const client = await open('short', { busyTimeoutMs: 40 });
    const reader = await open('reader', { isReadOnly: true });
    try {
      assert.equal(await timeoutOf(client), 40);
      assert.equal(await timeoutOf(reader), 5000);
      await whileSqliteLocked(file, async () => {
        await assert.rejects(read(client), {
          code: 'P1008',
          message: 'Operation has timed out',
        });
        await assert.rejects(
          client.$transaction([client.ormPrismaNote.count(), client.ormPrismaNote.count()]),
          SqlTimeoutError,
        );
        // A statement outside a transaction runs, and so does a transaction of a read-only instance.
        assert.equal((await client.$queryRawUnsafe<unknown[]>('SELECT n FROM counter')).length, 1);
        assert.equal(Number((await read(reader))[0]?.n), 30);
      });
      assert.equal(Number((await read(client))[0]?.n), 30);
      await assert.rejects(reader.$executeRawUnsafe('UPDATE counter SET n = 0'), {
        message: /attempt to write a readonly database/,
      });
    } finally {
      await Promise.all(prismas.list().map((i) => i.close()));
    }
  }, 60_000);
});
