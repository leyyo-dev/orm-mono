import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { ormSqlType } from '@leyyo/orm';
import type { typeorm } from '@leyyo/orm-typeorm';
import { OrmTypeorm, PrimaryKey, TypeormEntity, typeorms } from '@leyyo/orm-typeorm';
import {
  abortedOpen,
  silentTransaction,
  fakePostgres,
  SILENT_SQL,
  SLOW_SQL,
} from '../../../test/fake-postgres.ts';
import { fakeMysql } from '../../../test/fake-mysql.ts';
import { lockedRow } from '../../../test/oracle-lock.ts';
import { serverOf } from '../../../test/support.ts';

/** How long the client waits for a statement in these tests. */
const LIMIT_MS = 400;

@TypeormEntity('orm_typeorm_silent_note')
class OrmTypeormSilentNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

/** An entity whose table takes longer to make than a statement may. */
@TypeormEntity('leyyo-slow')
class OrmTypeormSlowNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

/** A migration longer than the limit of a statement. */
class OrmTypeormSlow1766620800001 implements typeorm.MigrationInterface {
  async up(runner: typeorm.QueryRunner): Promise<void> {
    await runner.query(SLOW_SQL);
  }

  down(): Promise<void> {
    return Promise.resolve();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  typeorms.$testReset();
});

describe('a PostgreSQL server that falls silent', () => {
  test('[orm-t288] an open given up by its signal fails at once and the next one opens', async () => {
    const server = await fakePostgres();
    const item = OrmTypeorm.create()
      .configure('postgres', server.options)
      .entities(OrmTypeormSilentNote)
      .native({ extra: { query_timeout: LIMIT_MS } })
      .attach();
    try {
      assert.ok((await abortedOpen(server, item, () => item.native.query('SELECT 1'))) < 1_000);
    } finally {
      await item.close();
      await server.close();
    }
  });

  test('[orm-t289] a transaction ends with its unanswered statement, and the client never runs another one', async () => {
    const server = await fakePostgres();
    const item = OrmTypeorm.create()
      .configure('postgres', server.options)
      .entities(OrmTypeormSilentNote)
      .native({ extra: { query_timeout: LIMIT_MS } })
      .attach();
    try {
      await item.resolve();
      const { tookMs, open } = await silentTransaction(
        server,
        () => item.native.transaction((manager) => manager.query(SILENT_SQL)),
        () => item.native.query('SELECT 1'),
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
  test('[orm-t298] a transaction ends with its unanswered statement, which is stopped on the server, and the connection never runs another one', async () => {
    vi.spyOn(ormSqlType, 'queryTimeoutOf').mockReturnValue({ query_timeout: LIMIT_MS });
    const server = await fakeMysql();
    const item = OrmTypeorm.create()
      .configure('mysql', server.options)
      .entities(OrmTypeormSilentNote)
      .attach();
    try {
      await item.resolve();
      const { tookMs, open } = await silentTransaction(
        server,
        () => item.native.transaction((manager) => manager.query(SILENT_SQL)),
        () => item.native.query('SELECT 1'),
      );
      assert.ok(tookMs < 2 * LIMIT_MS - 50, `the transaction took ${String(tookMs)} ms`);
      assert.equal(open, 1);
      // The cut statement does not run on.
      await vi.waitFor(() => {
        assert.ok(server.statements.some((i) => /^KILL CONNECTION [1-9]\d*$/.test(i)));
      });
    } finally {
      await item.close();
      await server.close();
    }
  });
});

describe('work without the limit of the client', () => {
  test('[orm-t300] migrations and schema work have none, nor has a transaction that lifted the limit of the server; the next statement has it again', async () => {
    vi.spyOn(ormSqlType, 'queryTimeoutOf').mockImplementation(({ statementTimeoutMs }) =>
      statementTimeoutMs === 0 ? {} : { query_timeout: LIMIT_MS },
    );
    const servers = { postgres: await fakePostgres(), mysql: await fakeMysql() };
    for (const type of ['postgres', 'mysql'] as const) {
      const item = OrmTypeorm.create(type)
        .configure(type, servers[type].options)
        .entities(OrmTypeormSlowNote)
        .native({ migrations: [OrmTypeormSlow1766620800001] })
        .attach();
      try {
        await item.resolve();
        if (type === 'mysql') {
          assert.equal((await item.native.runMigrations()).length, 1);
        } else {
          await item.native.synchronize();
          const lifted = item.native.transaction(async (manager) => {
            await manager.query('SET LOCAL statement_timeout = 0');
            await manager.query(SLOW_SQL);
          });
          assert.equal(await testTool.rejectionOf(lifted), undefined);
        }
        assert.ok((await testTool.rejectionOf(item.native.query(SLOW_SQL))) instanceof Error);
      } finally {
        await item.close();
        await servers[type].close();
      }
    }
  }, 30_000);
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('MySQL server', () => {
  test('[orm-t320] every connection tells the server its pool, next to the attributes of .native(...)', async () => {
    const item = OrmTypeorm.create()
      .configure('mysql', serverOf('SQL_MYSQL') as never)
      .entities(OrmTypeormSilentNote)
      .native({ extra: { connectAttributes: { shop: 'yes' } } })
      .attach();
    try {
      await item.resolve();
      const sql =
        "SELECT ATTR_NAME AS name, CONCAT(LENGTH(ATTR_VALUE)) AS size FROM performance_schema.session_account_connect_attrs WHERE PROCESSLIST_ID = CONNECTION_ID() AND ATTR_NAME IN ('leyyo_pool', 'shop') ORDER BY 1";
      const rows: unknown = await item.native.query(sql);
      testMatch.like(rows, [
        { name: 'leyyo_pool', size: '36' },
        { name: 'shop', size: '3' },
      ]);
    } finally {
      await item.close();
    }
  }, 30_000);
});

describe.skipIf(testTool.envOf('SQL_ORACLE')['host'] === undefined)('Oracle server', () => {
  test('[orm-t299] a statement that waits for a locked row fails at its limit, and the connection is not used again', async () => {
    const lock = await lockedRow('orm_stall_t299');
    const item = OrmTypeorm.create()
      .configure('oracle', { ...serverOf('SQL_ORACLE'), statementTimeoutMs: 500 } as never)
      .entities(OrmTypeormSilentNote)
      .attach();
    try {
      await item.resolve();
      const startedAt = Date.now();
      const failed = await testTool.rejectionOf(
        item.native.transaction(async (manager) => {
          // Its second checkout: the pool gives a session it had already.
          await item.native.query('SELECT 1 FROM DUAL');
          await manager.query(lock.waiting);
        }),
      );
      const tookMs = Date.now() - startedAt;
      assert.ok(failed instanceof Error && tookMs < 5_000, `it took ${String(tookMs)} ms`);
      await item.native.query('SELECT 1 FROM DUAL');
      assert.ok(Date.now() - startedAt < 6_000);
    } finally {
      await lock.free();
      await item.close();
    }
  }, 30_000);
});
