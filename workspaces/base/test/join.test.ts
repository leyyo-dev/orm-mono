import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { ServiceUnavailableError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { ormJoin } from '@leyyo/orm';

/** mysql2's error of a deadlock. */
const deadlockOf = (): Error =>
  Object.assign(new ServiceUnavailableError(), { errno: 1213, code: 'ER_LOCK_DEADLOCK' });

/** A promise connection of mysql2 whose `deadlock` statements fail, and what ran on it. */
const connectionOf = (deadlock: Error) => {
  const ran: string[] = [];
  const failsLater = {
    listeners: [] as ((e: unknown) => void)[],
    once(_event: string, listener: (e: unknown) => void) {
      failsLater.listeners.push(listener);
      return failsLater;
    },
  };
  const core = {
    query: (sql: string) => {
      ran.push(sql);
      return failsLater;
    },
  };
  const run = (sql: string): Promise<unknown> => {
    ran.push(sql);
    return sql === 'deadlock' ? Promise.reject(deadlock) : Promise.resolve(sql);
  };
  return { ran, failsLater, client: { connection: core, query: run, execute: run } };
};

describe('ormJoin on MySQL', () => {
  test('[orm-t322] after a deadlock the open transaction runs nothing more: no statement, no client taken, whoever heard of it', async () => {
    const seen = [];
    for (const heard of ['run', 'taken', 'stream'] as const) {
      const deadlock = deadlockOf();
      const { ran, failsLater, client } = connectionOf(deadlock);
      let lost: Error | undefined;
      const database = {
        activeNative: () => client,
        deadlockOf: (connection: object) => (connection === client.connection ? lost : undefined),
        noteDeadlock: (connection: object, e: unknown) => {
          if (connection === client.connection && e === deadlock) {
            lost = deadlock;
          }
        },
      };
      const pool = ormJoin.routed(
        database,
        {
          query: client.query,
          execute: client.execute,
          getConnection: () => Promise.resolve(client),
        },
        { run: ['query', 'execute'], take: { getConnection: undefined } },
      );
      const taken = await pool.getConnection();
      assert.equal(await pool.query('before'), 'before');
      if (heard === 'stream') {
        taken.connection.query('deadlock');
        for (const listener of failsLater.listeners) {
          listener(deadlock);
        }
      } else {
        const on = heard === 'run' ? pool : taken;
        assert.equal(await testTool.rejectionOf(on.execute('deadlock')), deadlock);
      }
      const later = [
        () => pool.query('after'),
        () => pool.execute('after'),
        () => pool.getConnection(),
        () => taken.query('after'),
      ];
      const refused = [];
      for (const run of later) {
        refused.push((await testTool.rejectionOf(run())) === deadlock);
      }
      seen.push({ heard, refused, ran });
    }
    const refused = [true, true, true, true];
    testMatch.same(
      seen,
      (['run', 'taken', 'stream'] as const).map((heard) => ({
        heard,
        refused,
        ran: ['before', 'deadlock'],
      })),
    );
  });

  test('[orm-t325] a stream on a client taken before the deadlock fails with it and never reaches the server', async () => {
    const deadlock = deadlockOf();
    const { ran, client } = connectionOf(deadlock);
    let lost: Error | undefined;
    const pool = ormJoin.routed(
      {
        activeNative: () => client,
        deadlockOf: () => lost,
        noteDeadlock: (_connection: object, e: unknown) => {
          lost = e as Error;
        },
      },
      { query: client.query, getConnection: () => Promise.resolve(client) },
      { run: ['query'], take: { getConnection: undefined } },
    );
    const taken = await pool.getConnection();
    assert.equal(await testTool.rejectionOf(pool.query('deadlock')), deadlock);
    assert.throws(
      () => taken.connection.query('later'),
      (e) => e === deadlock,
    );
    testMatch.same(ran, ['deadlock']);
  });

  test('[orm-t323] with an older driver, which says nothing of deadlocks, the calls pass as before', async () => {
    const deadlock = deadlockOf();
    const { ran, client } = connectionOf(deadlock);
    const pool = ormJoin.routed(
      { activeNative: () => client },
      { query: client.query, getConnection: () => Promise.resolve(client) },
      { run: ['query'], take: { getConnection: undefined } },
    );
    assert.equal(await testTool.rejectionOf(pool.query('deadlock')), deadlock);
    assert.equal(await (await pool.getConnection()).query('after'), 'after');
    testMatch.same(ran, ['deadlock', 'after']);
  });
});
