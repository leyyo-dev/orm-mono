import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { testMatch } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import { Field } from '@leyyo/core';
import { MikroormEntity, mikroorms, OrmMikroorm, PrimaryKey } from '@leyyo/orm-mikroorm';
import { sqls } from '@leyyo/sql';
import { sqliteWriters, whileSqliteLocked } from '../../../test/sqlite-writers.ts';

const WRITER = fileURLToPath(new URL('fixtures/sqlite-writer.ts', import.meta.url));
/** What each of the three processes reports, and the counter they raised: no update is lost. */
const ALL_WRITTEN = {
  reports: Array.from({ length: 3 }, () => ({ written: 10, locked: 0 })),
  counter: 30,
};

@MikroormEntity('orm_mikroorm_lock_note')
class OrmMikroormLockNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

afterEach(() => {
  mikroorms.$testReset();
  sqls.$testReset();
});

describe('SQLite with several processes on one file', () => {
  test('[orm-t248] a transaction takes the write lock when it starts, so processes that read before they write lose no update; one with readOnly does not', async () => {
    const file = vitestKit.tempFolder({}).pathOf('lock.db');
    testMatch.same(await sqliteWriters(WRITER, file), ALL_WRITTEN);

    const item = OrmMikroorm.create()
      .configure('sqlite', { file, busyTimeoutMs: 40 })
      .entities(OrmMikroormLockNote)
      .attach();
    await item.resolve();
    try {
      const read = (options?: { readOnly: boolean }): Promise<unknown> =>
        item
          .fork()
          .transactional(
            (em) =>
              em
                .getConnection()
                .execute('SELECT n FROM counter', [], 'all', em.getTransactionContext()),
            options,
          );
      testMatch.same(await item.fork().getConnection().execute('PRAGMA busy_timeout'), [
        { timeout: 40 },
      ]);
      await whileSqliteLocked(file, async () => {
        await assert.rejects(read(), { message: /database is locked/ });
        testMatch.same(await read({ readOnly: true }), [{ n: 30 }]);
      });
      testMatch.same(await read(), [{ n: 30 }]);
    } finally {
      await item.close();
    }
    const reader = OrmMikroorm.create('reader')
      .configure('sqlite', { file, isReadOnly: true })
      .entities(OrmMikroormLockNote)
      .attach();
    await reader.resolve();
    try {
      const connection = reader.fork().getConnection();
      testMatch.same(await connection.execute('SELECT n FROM counter'), [{ n: 30 }]);
      await assert.rejects(connection.execute('UPDATE counter SET n = 0'), {
        message: /attempt to write a readonly database/,
      });
    } finally {
      await reader.close();
    }
  }, 60_000);
});
