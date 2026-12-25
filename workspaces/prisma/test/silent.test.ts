import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { OrmPrisma, prismas } from '@leyyo/orm-prisma';
import { sqls } from '@leyyo/sql';
import { ormSqlType } from '@leyyo/orm';
import { PrismaClient } from './fixture/client/client.ts';
import { PrismaClient as MysqlClient } from './fixture/client-mysql/client.ts';
import {
  abortedOpen,
  silentTransaction,
  fakePostgres,
  limitQueries,
  SILENT_SQL,
} from '../../../test/fake-postgres.ts';
import { fakeMysql } from '../../../test/fake-mysql.ts';

/** How long the client waits for a statement in these tests. */
const LIMIT_MS = 400;

afterEach(() => {
  vi.restoreAllMocks();
  prismas.$testReset();
  sqls.$testReset();
});

describe('a PostgreSQL server that falls silent', () => {
  test('[orm-t282] an open given up by its signal fails at once and the next one opens', async () => {
    const server = await fakePostgres();
    const item = OrmPrisma.create()
      .configure('postgres', server.options)
      .client(PrismaClient)
      .attach();
    try {
      assert.ok(
        (await abortedOpen(server, item, () => item.native.$executeRawUnsafe('SELECT 1'))) < 1_000,
      );
    } finally {
      await item.close();
      await server.close();
    }
  });

  test('[orm-t283] a transaction ends with its unanswered statement, and the client never runs another one', async () => {
    const server = await fakePostgres();
    const item = OrmPrisma.create()
      .configure('postgres', server.options)
      .client(PrismaClient)
      .attach();
    try {
      await item.resolve();
      limitQueries(item.database.native as object, LIMIT_MS);
      const { tookMs, open } = await silentTransaction(
        server,
        () => item.native.$transaction((tx) => tx.$executeRawUnsafe(SILENT_SQL)),
        () => item.native.$executeRawUnsafe('SELECT 1'),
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
  test('[orm-t301] a transaction ends with its unanswered statement, and the connection never runs another one', async () => {
    vi.spyOn(ormSqlType, 'queryTimeoutOf').mockReturnValue({ query_timeout: LIMIT_MS });
    const server = await fakeMysql();
    const item = OrmPrisma.create().configure('mysql', server.options).client(MysqlClient).attach();
    try {
      await item.resolve();
      const { tookMs, open } = await silentTransaction(
        server,
        () => item.native.$transaction((tx) => tx.$executeRawUnsafe(SILENT_SQL)),
        () => item.native.$executeRawUnsafe('SELECT 1'),
      );
      assert.ok(tookMs < 2 * LIMIT_MS - 50, `the transaction took ${String(tookMs)} ms`);
      assert.equal(open, 1);
    } finally {
      await item.close();
      await server.close();
    }
  });
});
