import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { ormLimitLift, ormSqlType } from '@leyyo/orm';
import { OrmSequelize, PrimaryKey, SequelizeModel, sequelizes } from '@leyyo/orm-sequelize';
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

@SequelizeModel('orm_sequelize_silent_note')
class OrmSequelizeSilentNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

afterEach(() => {
  vi.restoreAllMocks();
  sequelizes.$testReset();
});

describe('a PostgreSQL server that falls silent', () => {
  test('[orm-t286] an open given up by its signal fails at once and the next one opens', async () => {
    const server = await fakePostgres();
    const item = OrmSequelize.create()
      .configure('postgres', server.options)
      .models(OrmSequelizeSilentNote)
      .native({ dialectOptions: { query_timeout: LIMIT_MS } })
      .attach();
    try {
      assert.ok((await abortedOpen(server, item, () => item.native.query('SELECT 1'))) < 1_000);
    } finally {
      await item.close();
      await server.close();
    }
  });

  test('[orm-t287] a transaction ends with its unanswered statement, and the client never runs another one', async () => {
    const server = await fakePostgres();
    const item = OrmSequelize.create()
      .configure('postgres', server.options)
      .models(OrmSequelizeSilentNote)
      .native({ dialectOptions: { query_timeout: LIMIT_MS } })
      .attach();
    try {
      await item.resolve();
      const { tookMs, open } = await silentTransaction(
        server,
        () =>
          item.native.transaction((transaction) => item.native.query(SILENT_SQL, { transaction })),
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
  test('[orm-t296] a transaction ends with its unanswered statement, which is stopped on the server, and the connection never runs another one', async () => {
    vi.spyOn(ormSqlType, 'queryTimeoutOf').mockReturnValue({ query_timeout: LIMIT_MS });
    const server = await fakeMysql();
    const item = OrmSequelize.create()
      .configure('mysql', server.options)
      .models(OrmSequelizeSilentNote)
      .attach();
    try {
      await item.resolve();
      const { tookMs, open } = await silentTransaction(
        server,
        () =>
          item.native.transaction((transaction) => item.native.query(SILENT_SQL, { transaction })),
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

  test('[orm-t306] sync() and the work of ormLimitLift have no limit of the client, on PostgreSQL and MySQL', async () => {
    vi.spyOn(ormSqlType, 'queryTimeoutOf').mockReturnValue({ query_timeout: LIMIT_MS });
    const servers = { postgres: await fakePostgres(), mysql: await fakeMysql() };
    for (const type of ['postgres', 'mysql'] as const) {
      const item = OrmSequelize.create(type)
        .configure(type, servers[type].options)
        .models(OrmSequelizeSilentNote)
        .native({
          hooks: {
            beforeBulkSync: async (): Promise<void> => {
              await sequelizes.get(type).native.query(SLOW_SQL);
            },
          },
        })
        .attach();
      try {
        await item.resolve();
        assert.equal(await testTool.rejectionOf(item.native.sync()), undefined);
        const lifted = ormLimitLift.run(() => item.native.query(SLOW_SQL));
        assert.equal(await testTool.rejectionOf(lifted), undefined);
        assert.ok((await testTool.rejectionOf(item.native.query(SLOW_SQL))) instanceof Error);
      } finally {
        await item.close();
        await servers[type].close();
      }
    }
  }, 15_000);
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('MySQL server', () => {
  test('[orm-t319] every connection tells the server its pool, next to the attributes of .native(...)', async () => {
    const item = OrmSequelize.create()
      .configure('mysql', serverOf('SQL_MYSQL') as never)
      .models(OrmSequelizeSilentNote)
      .native({ dialectOptions: { connectAttributes: { shop: 'yes' } } })
      .attach();
    try {
      await item.resolve();
      const sql =
        "SELECT ATTR_NAME AS name, CONCAT(LENGTH(ATTR_VALUE)) AS size FROM performance_schema.session_account_connect_attrs WHERE PROCESSLIST_ID = CONNECTION_ID() AND ATTR_NAME IN ('leyyo_pool', 'shop') ORDER BY 1";
      const [rows] = await item.native.query(sql);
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
  test('[orm-t297] a statement that waits for a locked row fails at its limit, and the connection is not used again', async () => {
    const lock = await lockedRow('orm_stall_t297');
    const item = OrmSequelize.create()
      .configure('oracle', { ...serverOf('SQL_ORACLE'), statementTimeoutMs: 500 } as never)
      .models(OrmSequelizeSilentNote)
      .attach();
    try {
      await item.resolve();
      const startedAt = Date.now();
      const failed = await testTool.rejectionOf(
        item.native.transaction((transaction) => item.native.query(lock.waiting, { transaction })),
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
