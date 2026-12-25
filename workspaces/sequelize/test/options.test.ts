import { EventEmitter } from 'node:events';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { Field } from '@leyyo/core';
import {
  OrmSequelize,
  OrmSequelizeHost,
  PrimaryKey,
  sequelize,
  SequelizeModel,
  sequelizes,
} from '@leyyo/orm-sequelize';

// What reached node-oracledb: its connection options and the connections it gave.
const seen = vi.hoisted(() => ({
  oracle: [] as Record<string, unknown>[],
  sessions: [] as { callTimeout: number }[],
}));

// node-oracledb as Sequelize gets it from the leyyo driver: it gives a connection that answers no
// statement.
vi.mock('@leyyo/sql-oracle/sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  oracledb: {
    getConnection: (options: Record<string, unknown>) => {
      seen.oracle.push(options);
      const session = Object.assign(new EventEmitter(), {
        callTimeout: 0,
        oracleServerVersionString: '23.4.0',
        execute: () => Promise.reject(new Error('no server in this test')),
        close: () => Promise.resolve(),
      });
      seen.sessions.push(session);
      return Promise.resolve(session);
    },
  },
}));

@SequelizeModel('orm_sequelize_option_note')
class OrmSequelizeOptionNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

const SERVER = { host: 'db.test', port: 4406, database: 'shop', user: 'app', password: 'secret' };

afterEach(() => {
  sequelizes.$testReset();
  seen.oracle.length = 0;
  seen.sessions.length = 0;
});

/** Resolves an instance of a type; the fake libraries answer no statement. */
async function resolve(
  type: 'postgres' | 'mysql' | 'mssql' | 'oracle',
  options: object,
  native: object = {},
) {
  OrmSequelize.create()
    .configure(type, { ...SERVER, ...options })
    .models(OrmSequelizeOptionNote)
    .native(native)
    .attach();
  await assert.rejects(new OrmSequelizeHost().resolve());
}

/** mysql2 (callback API) that records its connection options and the SET statements it ran. */
function fakeMysql() {
  const record = { connections: [] as Record<string, unknown>[], statements: [] as string[] };
  const dialectModule = {
    createConnection(options: Record<string, unknown>) {
      record.connections.push(options);
      const connection = Object.assign(new EventEmitter(), {
        stream: { destroyed: false },
        query(sql: unknown, ...rest: unknown[]) {
          const callback = rest.at(-1) as (e: unknown, result?: unknown) => void;
          if (typeof sql === 'string' && sql.startsWith('SET ')) {
            record.statements.push(sql);
            callback(null, {});
          } else {
            callback(new Error('no server in this test'));
          }
        },
        execute() {
          // Never called.
        },
        end(done?: () => void) {
          done?.();
        },
        destroy() {
          // Nothing to close.
        },
      });
      setImmediate(() => connection.emit('connect'));
      return connection;
    },
  };
  return { dialectModule, record };
}

describe('options of the leyyo driver that reach the database library', () => {
  test('[orm-t147] MySQL: ssl turns TLS on, the statement timeout limits every new session', async () => {
    const { dialectModule, record } = fakeMysql();
    await resolve('mysql', { ssl: true, statementTimeoutMs: 1500 }, { dialectModule });
    testMatch.same(record.connections[0]?.['ssl'], {});
    assert.ok(record.statements.includes('SET SESSION max_execution_time = 1500'));
  });

  test('[orm-t148] MySQL: the TLS details of .native(...) stay; without the options the 5-minute default limits every session', async () => {
    const tls = { ca: 'CA' };
    const first = fakeMysql();
    await resolve(
      'mysql',
      { ssl: true },
      { dialectModule: first.dialectModule, dialectOptions: { ssl: tls } },
    );
    testMatch.same(first.record.connections[0]?.['ssl'], tls);
    testMatch.same(
      first.record.statements.filter((s) => s.includes('max_execution_time')),
      ['SET SESSION max_execution_time = 300000'],
    );
  });

  test('[orm-t273] PostgreSQL: the client keeps its socket alive and limits a query a little above the statement timeout; dialectOptions of .native(...) stay and win', async () => {
    const options: object[] = [];
    vi.spyOn(sequelize.Sequelize.prototype, 'authenticate').mockImplementation(function (
      this: sequelize.Sequelize,
    ) {
      options.push((this as unknown as { options: object }).options);
      return Promise.reject(new Error('no server in this test'));
    });
    try {
      await resolve('postgres', { statementTimeoutMs: 2000 });
      testMatch.like(options[0], {
        dialectOptions: {
          keepAlive: true,
          keepAliveInitialDelayMillis: 10_000,
          statement_timeout: 2000,
          query_timeout: 12_000,
        },
      });
      sequelizes.$testReset();
      await resolve(
        'postgres',
        { statementTimeoutMs: 0 },
        { dialectOptions: { application_name: 'shop' } },
      );
      testMatch.like(options[1], { dialectOptions: { application_name: 'shop' } });
      assert.equal(
        (options[1] as { dialectOptions: object & { query_timeout?: number } }).dialectOptions
          .query_timeout,
        undefined,
      );
    } finally {
      vi.restoreAllMocks();
    }
  });

  test('[orm-t149] Oracle: ssl connects over tcps, the statement timeout is the call timeout', async () => {
    await resolve('oracle', { ssl: true, statementTimeoutMs: 2500 });
    assert.equal(seen.oracle[0]?.['connectString'], 'tcps://db.test:4406/shop');
    assert.equal(seen.sessions[0]?.callTimeout, 2500);
  });

  test('[orm-t150] Oracle: without the options tcps off loopback (common-1660), and the 5-minute default call timeout', async () => {
    await resolve('oracle', {});
    assert.equal(seen.oracle[0]?.['connectString'], 'tcps://db.test:4406/shop');
    assert.equal(seen.sessions[0]?.callTimeout, 300_000);
  });

  test('[orm-t151] MySQL: the connect timeout reaches mysql2, the acquire timeout bounds the pool (15 s by default)', async () => {
    const options: object[] = [];
    vi.spyOn(sequelize.Sequelize.prototype, 'authenticate').mockImplementation(function (
      this: sequelize.Sequelize,
    ) {
      options.push((this as unknown as { options: object }).options);
      return Promise.reject(new Error('no server in this test'));
    });
    try {
      const { dialectModule } = fakeMysql();
      await resolve('mysql', { connectTimeoutMs: 3000 }, { dialectModule });
      testMatch.like(options[0], {
        pool: { acquire: 15_000 },
        dialectOptions: { connectTimeout: 3000 },
      });
      sequelizes.$testReset();
      await resolve('mssql', { pool: { acquireTimeoutMs: 500 } });
      testMatch.like(options[1], {
        pool: { acquire: 500 },
        dialectOptions: { options: { connectTimeout: 10_000, requestTimeout: 300_000 } },
      });
    } finally {
      vi.restoreAllMocks();
    }
  });
});
