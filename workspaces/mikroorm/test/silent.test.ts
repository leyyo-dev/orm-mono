import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { MikroormEntity, mikroorms, OrmMikroorm, PrimaryKey } from '@leyyo/orm-mikroorm';
import { sqls } from '@leyyo/sql';
import {
  abortedOpen,
  silentTransaction,
  fakePostgres,
  limitQueries,
  SILENT_SQL,
} from '../../../test/fake-postgres.ts';
import { fakeMysql } from '../../../test/fake-mysql.ts';
import { lockedRow } from '../../../test/oracle-lock.ts';
import { serverOf } from '../../../test/support.ts';

/** How long the client waits for a statement in these tests. */
const LIMIT_MS = 400;

@MikroormEntity('orm_mikroorm_silent_note')
class OrmMikroormSilentNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

afterEach(() => {
  mikroorms.$testReset();
  sqls.$testReset();
});

describe('a PostgreSQL server that falls silent', () => {
  test('[orm-t284] an open given up by its signal fails at once and the next one opens', async () => {
    const server = await fakePostgres();
    const item = OrmMikroorm.create()
      .configure('postgres', server.options)
      .entities(OrmMikroormSilentNote)
      // The fake server has no catalog to find the database in.
      .native({ ensureDatabase: false })
      .attach();
    try {
      assert.ok(
        (await abortedOpen(server, item, () => item.fork().getConnection().execute('SELECT 1'))) <
          1_000,
      );
    } finally {
      await item.close();
      await server.close();
    }
  });

  test('[orm-t285] a transaction ends with its unanswered statement, and the client never runs another one', async () => {
    const server = await fakePostgres();
    const item = OrmMikroorm.create()
      .configure('postgres', server.options)
      .entities(OrmMikroormSilentNote)
      // The fake server has no catalog to find the database in.
      .native({ ensureDatabase: false })
      .attach();
    try {
      await item.resolve();
      limitQueries(item.database.native as object, LIMIT_MS);
      const { tookMs, open } = await silentTransaction(
        server,
        () =>
          item
            .fork()
            .transactional((em) =>
              em.getConnection().execute(SILENT_SQL, [], 'all', em.getTransactionContext()),
            ),
        () => item.fork().getConnection().execute('SELECT 1'),
      );
      assert.ok(tookMs < 2 * LIMIT_MS - 50, `the transaction took ${String(tookMs)} ms`);
      assert.equal(open, 1);
    } finally {
      await item.close();
      await server.close();
    }
  });
});

describe('a MySQL server that falls silent', () => {
  test('[orm-t304] a transaction ends with its unanswered statement, and the connection never runs another one', async () => {
    const server = await fakeMysql();
    const item = OrmMikroorm.create()
      .configure('mysql', { ...server.options, statementTimeoutMs: LIMIT_MS })
      .entities(OrmMikroormSilentNote)
      .native({ ensureDatabase: false })
      .attach();
    try {
      await item.resolve();
      const { tookMs, open } = await silentTransaction(
        server,
        () => item.fork().transactional((em) => em.getConnection().execute(SILENT_SQL)),
        () => item.fork().getConnection().execute('SELECT 1'),
      );
      assert.ok(tookMs < 5_000, `the transaction took ${String(tookMs)} ms`);
      assert.equal(open, 1);
    } finally {
      await item.close();
      await server.close();
    }
  });
});

describe.skipIf(testTool.envOf('SQL_ORACLE')['host'] === undefined)('Oracle server', () => {
  test('[orm-t303] a statement that waits for a locked row fails at its limit, and the connection is not used again', async () => {
    const lock = await lockedRow('orm_stall_t303');
    const item = OrmMikroorm.create()
      .configure('oracle', { ...serverOf('SQL_ORACLE'), statementTimeoutMs: 500 } as never)
      .entities(OrmMikroormSilentNote)
      .attach();
    const run = (sql: string): Promise<unknown> => item.fork().getConnection().execute(sql);
    try {
      await item.resolve();
      // The later checkouts: the pool gives a session it had already.
      await run('SELECT 1 FROM DUAL');
      const startedAt = Date.now();
      const failed = await testTool.rejectionOf(run(lock.waiting));
      const tookMs = Date.now() - startedAt;
      assert.ok(failed instanceof Error && tookMs < 5_000, `it took ${String(tookMs)} ms`);
      await run('SELECT 1 FROM DUAL');
      assert.ok(Date.now() - startedAt < 6_000);
    } finally {
      await lock.free();
      await item.close();
    }
  }, 30_000);
});
