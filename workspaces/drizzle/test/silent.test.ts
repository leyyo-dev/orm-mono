import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { drizzle, drizzles, OrmDrizzle } from '@leyyo/orm-drizzle';
import { sqls } from '@leyyo/sql';
import { ormSqlType } from '@leyyo/orm';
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
  drizzles.$testReset();
  sqls.$testReset();
});

describe('a PostgreSQL server that falls silent', () => {
  test('[orm-t280] an open given up by its signal fails at once and the next one opens', async () => {
    const server = await fakePostgres();
    const item = OrmDrizzle.create().configure('postgres', server.options).schema({}).attach();
    try {
      assert.ok(
        (await abortedOpen(server, item, () => item.native.execute(drizzle.sql`SELECT 1`))) < 1_000,
      );
    } finally {
      await item.close();
      await server.close();
    }
  });

  test('[orm-t281] a transaction ends with its unanswered statement, and the client never runs another one', async () => {
    const server = await fakePostgres();
    const item = OrmDrizzle.create().configure('postgres', server.options).schema({}).attach();
    try {
      await item.resolve();
      limitQueries(item.database.native as object, LIMIT_MS);
      const { tookMs, open } = await silentTransaction(
        server,
        () => item.native.transaction((tx) => tx.execute(drizzle.sql.raw(SILENT_SQL))),
        () => item.native.execute(drizzle.sql`SELECT 1`),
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
  test('[orm-t302] a transaction ends with its unanswered statement, and the connection never runs another one', async () => {
    vi.spyOn(ormSqlType, 'queryTimeoutOf').mockReturnValue({ query_timeout: LIMIT_MS });
    const server = await fakeMysql();
    const item = OrmDrizzle.create().configure('mysql', server.options).schema({}).attach();
    try {
      await item.resolve();
      const { tookMs } = await silentTransaction(
        server,
        () => item.native.transaction((tx) => tx.execute(drizzle.sql.raw(SILENT_SQL))),
        () => item.native.execute(drizzle.sql`SELECT 1`),
      );
      assert.ok(tookMs < 2 * LIMIT_MS - 50, `the transaction took ${String(tookMs)} ms`);
      // The connection that ended the statement on the server (KILL) is closed soon.
      await vi.waitFor(() => {
        assert.equal(server.open, 1);
      });
      assert.ok(server.statements.some((sql) => /^KILL (?:QUERY|CONNECTION) [1-9]\d*$/.test(sql)));
    } finally {
      await item.close();
      await server.close();
    }
  });
});
