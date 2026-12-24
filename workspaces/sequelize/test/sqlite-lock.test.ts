import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testMatch } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { Field } from '@leyyo/core';
import {
  OrmSequelize,
  PrimaryKey,
  sequelize,
  SequelizeModel,
  sequelizes,
  type OrmSequelizeNative,
} from '@leyyo/orm-sequelize';
import { sqliteWriters, whileSqliteLocked } from '../../../test/sqlite-writers.ts';

const WRITER = fileURLToPath(new URL('fixtures/sqlite-writer.ts', import.meta.url));
/** What each of the three processes reports, and the counter they raised: no update is lost. */
const ALL_WRITTEN = {
  reports: Array.from({ length: 3 }, () => ({ written: 10, locked: 0 })),
  counter: 30,
};

@SequelizeModel('orm_sequelize_lock_note')
class OrmSequelizeLockNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

const { TYPES } = sequelize.Transaction;

afterEach(() => {
  sequelizes.$testReset();
});

/** An instance on the file, open. */
async function open(
  name: string,
  options: { file: string; busyTimeoutMs?: number; isReadOnly?: boolean },
  native: OrmSequelizeNative = {},
): Promise<OrmSequelize> {
  const item = OrmSequelize.create(name)
    .configure('sqlite', options)
    .models(OrmSequelizeLockNote)
    .native(native)
    .attach();
  await item.resolve();
  return item;
}

describe('SQLite with several processes on one file', () => {
  test('[orm-t250] a transaction takes the write lock when it starts, so processes that read before they write lose no update; readOnly, type and transactionType win; those of one process wait in order', async () => {
    const file = vitestKit.tempFolder({}).pathOf('lock.db');
    testMatch.same(await sqliteWriters(WRITER, file), ALL_WRITTEN);

    const { native: db } = await open('short', { file, busyTimeoutMs: 40 });
    const { native: usual } = await open('usual', { file });
    const { native: deferred } = await open(
      'deferred',
      { file, busyTimeoutMs: 40 },
      { transactionType: TYPES.DEFERRED },
    );
    const read = (
      from: typeof db,
      options: sequelize.TransactionOptions = {},
      sql = 'SELECT n FROM counter',
    ): Promise<unknown> =>
      from.transaction(options, async (transaction) => {
        const [rows] = await from.query(sql, { transaction });
        return rows;
      });
    try {
      // On the connection of a transaction too, which Sequelize opens for it.
      testMatch.same(await read(db, {}, 'PRAGMA busy_timeout'), [{ timeout: 40 }]);
      testMatch.same(await read(usual, {}, 'PRAGMA busy_timeout'), [{ timeout: 5000 }]);
      await whileSqliteLocked(file, async () => {
        const locked = { message: /database is locked/ };
        const startedAt = performance.now();
        await assert.rejects(read(db), locked);
        // Once, not five times (Sequelize's own retry).
        assert.ok(performance.now() - startedAt < 5 * 40);
        await assert.rejects(db.transaction(), locked);
        await assert.rejects(read(db, { readOnly: true, type: TYPES.IMMEDIATE }), locked);
        await assert.rejects(read(deferred, { type: TYPES.IMMEDIATE }), locked);
        testMatch.same(await read(db, { readOnly: true }), [{ n: 30 }]);
        testMatch.same(await read(db, { type: TYPES.DEFERRED }), [{ n: 30 }]);
        testMatch.same(await read(deferred), [{ n: 30 }]);
      });

      // More transactions of one process than Node has threads for, managed and not.
      const raise = async (transaction: sequelize.Transaction): Promise<void> => {
        const [rows] = await db.query('SELECT n FROM counter', { transaction });
        await sleep(2);
        const n = (rows as { n: number }[])[0]?.n ?? 0;
        await db.query(`UPDATE counter SET n = ${String(n + 1)}`, { transaction });
        // A savepoint of it waits for nobody.
        await db.transaction({ transaction }, () => Promise.resolve());
      };
      await Promise.all(
        Array.from({ length: 12 }, async (_, index) => {
          if (index % 2 === 0) {
            await db.transaction(raise);
            return;
          }
          const transaction = await db.transaction();
          await raise(transaction);
          await transaction.commit();
        }),
      );
      testMatch.same(await read(db), [{ n: 42 }]);
    } finally {
      await Promise.all(sequelizes.list().map((i) => i.close()));
    }
  }, 60_000);

  test('[orm-t255] isReadOnly opens the file for reading only: writes fail, transactions read, and a missing file is not made', async () => {
    const folder = vitestKit.tempFolder({});
    const file = folder.pathOf('read.db');
    const { native: writer } = await open('writer', { file });
    await writer.query('CREATE TABLE counter (n INTEGER NOT NULL)');
    await writer.query('INSERT INTO counter (n) VALUES (1)');
    const missing = folder.pathOf('none/missing.db');
    try {
      const { native: reader } = await open(
        'reader',
        { file, isReadOnly: true },
        // The mode of the application (read and write) does not win over isReadOnly.
        { dialectOptions: { mode: 2 } },
      );
      const readonly = { message: /attempt to write a readonly database/ };
      await assert.rejects(reader.query('UPDATE counter SET n = 2'), readonly);
      await assert.rejects(reader.sync(), readonly);
      await reader.transaction(async (transaction) => {
        testMatch.same((await reader.query('SELECT n FROM counter', { transaction }))[0], [
          { n: 1 },
        ]);
        await assert.rejects(reader.query('DELETE FROM counter', { transaction }), readonly);
      });
      await assert.rejects(open('missing', { file: missing, isReadOnly: true }), {
        message: /unable to open database file/,
      });
      assert.equal(existsSync(dirname(missing)), false);
      testMatch.same((await writer.query('SELECT n FROM counter'))[0], [{ n: 1 }]);
    } finally {
      await Promise.all(sequelizes.list().map((i) => i.close()));
    }
  });
});
