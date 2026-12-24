import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { testMatch } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import { drizzle, drizzles, OrmDrizzle } from '@leyyo/orm-drizzle';
import { sqls } from '@leyyo/sql';
import { sqliteWriters, whileSqliteLocked } from '../../../test/sqlite-writers.ts';

const WRITER = fileURLToPath(new URL('fixtures/sqlite-writer.ts', import.meta.url));
/** What each of the three processes reports, and the counter they raised: no update is lost. */
const ALL_WRITTEN = {
  reports: Array.from({ length: 3 }, () => ({ written: 10, locked: 0 })),
  counter: 30,
};

const { sql } = drizzle;

afterEach(() => {
  drizzles.$testReset();
  sqls.$testReset();
});

describe('SQLite with several processes on one file', () => {
  test('[orm-t247] a transaction takes the write lock when it starts, so processes that read before they write lose no update; behavior wins', async () => {
    const file = vitestKit.tempFolder({}).pathOf('lock.db');
    testMatch.same(await sqliteWriters(WRITER, file), ALL_WRITTEN);

    const item = OrmDrizzle.create()
      .configure('sqlite', { file, busyTimeoutMs: 40 })
      .schema({})
      .attach();
    await item.resolve();
    try {
      const db = item.native;
      const read = (behavior?: 'deferred' | 'immediate'): Promise<unknown[]> =>
        db.transaction(
          (tx) => tx.all(sql`SELECT n FROM counter`),
          behavior === undefined ? undefined : { behavior },
        );
      testMatch.same(await db.all(sql`PRAGMA busy_timeout`), [[40]]);
      await whileSqliteLocked(file, async () => {
        await assert.rejects(read(), { message: /begin immediate/ });
        await assert.rejects(read('immediate'), { message: /begin immediate/ });
        testMatch.same(await read('deferred'), [[30]]);
      });
      testMatch.same(await read(), [[30]]);
    } finally {
      await item.close();
    }
    const reader = OrmDrizzle.create('reader')
      .configure('sqlite', { file, isReadOnly: true })
      .schema({})
      .attach();
    await reader.resolve();
    try {
      testMatch.same(await reader.native.all(sql`SELECT n FROM counter`), [[30]]);
      await assert.rejects(reader.native.run(sql`UPDATE counter SET n = 0`), (e: Error) =>
        `${e.message} ${String(e.cause)}`.includes('attempt to write a readonly database'),
      );
    } finally {
      await reader.close();
    }
  }, 60_000);
});
