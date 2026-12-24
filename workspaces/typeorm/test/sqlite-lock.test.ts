import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { statSync } from 'node:fs';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { testMatch } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import { Field } from '@leyyo/core';
import type { typeorm } from '@leyyo/orm-typeorm';
import { OrmTypeorm, PrimaryKey, TypeormEntity, typeorms } from '@leyyo/orm-typeorm';
import { sqliteWriters, whileSqliteLocked } from '../../../test/sqlite-writers.ts';

const WRITER = fileURLToPath(new URL('fixtures/sqlite-writer.ts', import.meta.url));
const MIGRATOR = fileURLToPath(new URL('fixtures/sqlite-migrator.ts', import.meta.url));
/** What each of the three processes reports, and the counter they raised: no update is lost. */
const ALL_WRITTEN = {
  reports: Array.from({ length: 3 }, () => ({ written: 10, locked: 0 })),
  counter: 30,
};

@TypeormEntity('orm_typeorm_lock_note')
class OrmTypeormLockNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

/** Whether a migration held the write lock before it ran a statement. */
const seen: boolean[] = [];
let migrated = '';

/** A migration, which TypeORM runs in a transaction while it connects. */
class OrmTypeormLock1766534400000 implements typeorm.MigrationInterface {
  async up(runner: typeorm.QueryRunner): Promise<void> {
    await whileSqliteLocked(migrated, (isLocked) => {
      // Nobody else gets the lock: this transaction has it.
      seen.push(!isLocked && runner.isTransactionActive);
      return Promise.resolve();
    });
  }

  down(): Promise<void> {
    return Promise.resolve();
  }
}

afterEach(() => {
  typeorms.$testReset();
});

describe('SQLite with several processes on one file', () => {
  test('[orm-t251] a transaction takes the write lock when it starts, also that of a migration, so processes that read before they write lose no update; a read-only instance never does', async () => {
    const file = vitestKit.tempFolder({}).pathOf('lock.db');
    testMatch.same(await sqliteWriters(WRITER, file), ALL_WRITTEN);

    const open = async (name: string, options: object, native = {}): Promise<OrmTypeorm> => {
      const item = OrmTypeorm.create(name)
        .configure('sqlite', { file, ...options })
        .entities(OrmTypeormLockNote)
        .native(native)
        .attach();
      await item.resolve();
      return item;
    };
    const timeoutOf = (item: OrmTypeorm): Promise<unknown> =>
      item.native.query('PRAGMA busy_timeout');
    const read = (item: OrmTypeorm): Promise<unknown> =>
      item.native.transaction((manager) => manager.query('SELECT n FROM counter'));
    try {
      const short = await open('short', { busyTimeoutMs: 40 });
      const reader = await open('reader', { isReadOnly: true });
      const own = await open('own', { busyTimeoutMs: 40 }, { timeout: 70 });
      testMatch.same(await timeoutOf(short), [{ timeout: 40 }]);
      testMatch.same(await timeoutOf(reader), [{ timeout: 5000 }]);
      testMatch.same(await timeoutOf(own), [{ timeout: 70 }]);
      await whileSqliteLocked(file, async () => {
        await assert.rejects(read(short), { message: /database is locked/ });
        testMatch.same(await read(reader), [{ n: 30 }]);
      });
      testMatch.same(await read(short), [{ n: 30 }]);
      await assert.rejects(reader.native.query('UPDATE counter SET n = 0'), {
        message: /attempt to write a readonly database/,
      });

      migrated = file;
      await open(
        'migrated',
        {},
        { migrations: [OrmTypeormLock1766534400000], migrationsRun: true },
      );
      testMatch.same(seen, [true]);
    } finally {
      await Promise.all(typeorms.list().map((i) => i.close()));
    }
  }, 60_000);

  test('[orm-t256] processes that start with migrationsRun on one file run a migration once; the others wait for it and start', async () => {
    const file = vitestKit.tempFolder({}).pathOf('migrated.db');
    const children = Array.from({ length: 3 }, () =>
      fork(MIGRATOR, [file], {
        // The sources of the packages, as the tests themselves; the built ones with `--mode dist`.
        execArgv: [
          '--import',
          'tsx',
          ...(process.env['MODE'] === 'dist' ? [] : ['--conditions=@leyyo/orm-mono']),
        ],
      }),
    );
    await Promise.all(children.map((child) => once(child, 'message')));
    const answers = children.map(async (child) => {
      const [answer] = (await once(child, 'message')) as [string];
      return answer;
    });
    for (const child of children) {
      child.send('go');
    }
    testMatch.same(await Promise.all(answers), ['ok', 'ok', 'ok']);
    const database = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(database.prepare('SELECT COUNT(*) AS n FROM migrated').get()?.['n'], 1);
      assert.equal(database.prepare('SELECT COUNT(*) AS n FROM migrations').get()?.['n'], 1);
    } finally {
      database.close();
    }
  }, 60_000);

  test('[orm-t260] the same in the transaction modes each and none, whose lock is an empty database beside the file', async () => {
    for (const mode of ['each', 'none']) {
      const file = vitestKit.tempFolder({}).pathOf(`migrated-${mode}.db`);
      const children = Array.from({ length: 3 }, () =>
        fork(MIGRATOR, [file, mode], {
          execArgv: [
            '--import',
            'tsx',
            ...(process.env['MODE'] === 'dist' ? [] : ['--conditions=@leyyo/orm-mono']),
          ],
        }),
      );
      await Promise.all(children.map((child) => once(child, 'message')));
      const answers = children.map(async (child) => {
        const [answer] = (await once(child, 'message')) as [string];
        return answer;
      });
      for (const child of children) {
        child.send('go');
      }
      testMatch.same(await Promise.all(answers), ['ok', 'ok', 'ok']);
      const database = new DatabaseSync(file, { readOnly: true });
      try {
        assert.equal(database.prepare('SELECT COUNT(*) AS n FROM migrated').get()?.['n'], 1);
        assert.equal(database.prepare('SELECT COUNT(*) AS n FROM migrations').get()?.['n'], 1);
      } finally {
        database.close();
      }
      assert.equal(statSync(`${file}-migrations-lock`).size, 0);
    }
  }, 60_000);
});
