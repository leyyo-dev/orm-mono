import { EventEmitter } from 'node:events';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  OrmTypeorm,
  OrmTypeormHost,
  PrimaryKey,
  TypeormEntity,
  typeorms,
} from '@leyyo/orm-typeorm';
import { Field } from '@leyyo/core';

// What reached the database libraries: their pool options and what ran on a new connection.
const seen = vi.hoisted(() => ({
  oracle: [] as Record<string, unknown>[],
}));

// node-oracledb as TypeORM gets it from the leyyo driver: it records the pool and refuses it.
vi.mock('@leyyo/sql-oracle', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  oracledb: {
    createPool: (options: Record<string, unknown>, done: (e: unknown) => void) => {
      seen.oracle.push(options);
      done(new Error('no server in this test'));
    },
  },
}));

@TypeormEntity('orm_typeorm_option_note')
class OrmTypeormOptionNote {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
}

const SERVER = { host: 'db.test', port: 4406, database: 'shop', user: 'app', password: 'secret' };

afterEach(() => {
  typeorms.$testReset();
  seen.oracle.length = 0;
});

/** Resolves an instance of a type; the fake libraries refuse to connect. */
async function resolve(type: 'mysql' | 'oracle', options: object, native: object = {}) {
  OrmTypeorm.create()
    .configure(type, { ...SERVER, ...options })
    .entities(OrmTypeormOptionNote)
    .native(native)
    .attach();
  await assert.rejects(new OrmTypeormHost().resolve());
}

/** mysql2 (callback API) that records its pool options and the statements of new connections. */
function fakeMysql() {
  const record = { pools: [] as Record<string, unknown>[], statements: [] as string[] };
  const driver = {
    createPool(options: Record<string, unknown>) {
      record.pools.push(options);
      const pool = Object.assign(new EventEmitter(), {
        getConnection(done: (e: unknown) => void) {
          pool.emit('connection', {
            query(sql: string, callback: (e: unknown) => void) {
              record.statements.push(sql);
              callback(null);
            },
          });
          done(new Error('no server in this test'));
        },
        end(done: () => void) {
          done();
        },
      });
      return pool;
    },
  };
  return { driver, record };
}

describe('[4.1] options of the leyyo driver that reach the database library', () => {
  test('[4.1.1] MySQL: ssl turns TLS on, the statement timeout limits every new session', async () => {
    const { driver, record } = fakeMysql();
    await resolve('mysql', { ssl: true, statementTimeoutMs: 1500 }, { driver });
    testMatch.same(record.pools[0]?.['ssl'], {});
    testMatch.same(record.statements, ['SET SESSION max_execution_time = 1500']);
  });

  test('[4.1.2] MySQL: the TLS details of .native({ ssl }) stay; without the options the 5-minute default limits every session', async () => {
    const tls = { ca: 'CA', rejectUnauthorized: true };
    const first = fakeMysql();
    await resolve('mysql', { ssl: true }, { driver: first.driver, ssl: tls });
    testMatch.same(first.record.pools[0]?.['ssl'], tls);
    testMatch.same(first.record.statements, ['SET SESSION max_execution_time = 300000']);
    typeorms.$testReset();
    const second = fakeMysql();
    await resolve('mysql', { ssl: false }, { driver: second.driver, ssl: tls });
    assert.equal(second.record.pools[0]?.['ssl'], undefined);
  });

  test('[4.1.3] Oracle: ssl connects over tcps, the statement timeout is the call timeout of a session', async () => {
    await resolve('oracle', { ssl: true, statementTimeoutMs: 2500 });
    const options = seen.oracle[0] ?? {};
    assert.equal(options['connectString'], 'tcps://db.test:4406/shop');
    const session = { callTimeout: 0 };
    const done = vi.fn();
    (options['sessionCallback'] as (c: object, tag: string, done: () => void) => void)(
      session,
      '',
      done,
    );
    assert.equal(session.callTimeout, 2500);
    assert.equal(done.mock.calls.length, 1);
  });

  test('[4.1.4] Oracle: without ssl the service name is used over TCP; the default statement limit is the call timeout', async () => {
    await resolve('oracle', {});
    const options = seen.oracle[0] ?? {};
    assert.ok(String(options['connectString']).includes('(PROTOCOL=TCP)'));
    assert.ok(String(options['connectString']).includes('(SERVICE_NAME=shop)'));
    const session = { callTimeout: 0 };
    (options['sessionCallback'] as (c: object, tag: string, done: () => void) => void)(
      session,
      '',
      () => undefined,
    );
    assert.equal(session.callTimeout, 300_000);
  });
});
