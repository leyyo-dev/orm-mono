import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import mysql from 'mysql2';
import { ServiceUnavailableError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { ormLimitLift, ormMysqlSilence, ormOracleStall, ormPgSilence } from '@leyyo/orm';
import { fakeMysql } from '../../../test/fake-mysql.ts';
import { SILENT_SQL, SLOW_SQL } from '../../../test/fake-postgres.ts';

/** How long the client waits for a statement in these tests. */
const LIMIT_MS = 400;

/** A client of `pg` that answers each statement with the `query_timeout` it is given. */
const limitedClient = (
  answerOf: (sql: unknown) => unknown = () => undefined,
): ((sql: unknown, done?: (e: unknown, result?: unknown) => void) => unknown) => {
  const connectionParameters = { query_timeout: 310_000 };
  const client = {
    connectionParameters,
    query: (sql?: unknown, done?: (e: unknown, result?: unknown) => void): unknown => {
      const answer = answerOf(sql);
      done?.(answer instanceof Error ? answer : null, answer);
      return connectionParameters.query_timeout;
    },
    end: () => Promise.resolve(),
  };
  ormPgSilence.watch(client);
  return client.query;
};
/** The limit of a statement after others ran on the same client. */
const limitAfter = (...before: string[]): unknown => {
  const query = limitedClient();
  before.forEach((sql) => query(sql));
  return query('SELECT 1');
};

/** Whether a statement that takes `tookMs` is cut at 310 s on a connection that ran `before`. */
const isCut = async (
  sql: string,
  before: readonly string[] = [],
  tookMs = 400_000,
  multipleStatements = false,
): Promise<boolean> => {
  const connection = {
    config: { multipleStatements },
    execute: () => undefined,
    destroy: () => undefined,
    query: (given: string, done: (e: unknown) => void) => {
      setTimeout(done, given === sql ? tookMs : 0, null);
    },
  };
  ormMysqlSilence.watch(connection, {
    limitMs: 310_000,
    errorOf: () => new ServiceUnavailableError(),
  });
  const run = async (given: string): Promise<unknown> => {
    let answer: unknown;
    connection.query(given, (e) => {
      answer = e;
    });
    await vi.advanceTimersByTimeAsync(given === sql ? tookMs : 1);
    return answer;
  };
  for (const given of before) {
    await run(given);
  }
  return (await run(sql)) instanceof ServiceUnavailableError;
};

/** An insert of about a megabyte whose values hold the words the guards look for. */
const LARGE_SQL = `INSERT INTO n (t) VALUES ${Array.from({ length: 32_000 }, () => "('please set the table for two')").join(',')}`;

afterEach(() => {
  vi.useRealTimers();
});

describe('ormPgSilence', () => {
  test('[orm-t293] the query_timeout of a client follows the statement_timeout its statements set, and the work of ormLimitLift has none', () => {
    const connectionParameters = { query_timeout: 310_000 };
    const client = {
      connectionParameters,
      query: (): unknown => connectionParameters.query_timeout,
      end: () => Promise.resolve(),
    };
    ormPgSilence.watch(client);
    const query = client.query as (sql: unknown) => unknown;
    const limits = [
      'BEGIN',
      'SET LOCAL statement_timeout = 0',
      { text: 'CREATE INDEX i ON n (id)' },
      'ROLLBACK TO SAVEPOINT a',
      'COMMIT',
      'SELECT 1',
      "SET LOCAL statement_timeout TO '20min'",
      'ROLLBACK',
      "SELECT set_config('statement_timeout', '0', true)",
      'COMMIT',
      'SET statement_timeout = 1000; SELECT 1',
      'COMMIT',
      'RESET statement_timeout',
      'SHOW statement_timeout',
    ].map((sql) => query(sql));
    testMatch.same(
      limits,
      [310_000, 0, 0, 0, 0, 310_000, 1_210_000, 1_210_000, 0, 0, 0, 310_000, 310_000, 310_000],
    );
    assert.equal(
      ormLimitLift.run(() => query('SELECT 1')),
      0,
    );
    assert.equal(connectionParameters.query_timeout, 310_000);
  });

  test('[orm-t307] the query_timeout only ever rises: a statement that names the limit without setting it, or whose setting may be undone, does not shorten it', () => {
    const FIVE = "SET statement_timeout = '5s'";
    testMatch.same(
      {
        role: limitAfter("ALTER ROLE web SET statement_timeout = '5s'"),
        createdFunction: limitAfter(
          "CREATE FUNCTION f() RETURNS int LANGUAGE sql SET statement_timeout = 0 AS 'select 1'",
        ),
        column: limitAfter('UPDATE tenants SET statement_timeout = 0 WHERE id = 1'),
        shorter: limitAfter(FIVE),
        rolledBack: limitAfter('SET statement_timeout = 0', 'BEGIN', FIVE, 'ROLLBACK'),
        committed: limitAfter('SET statement_timeout = 0', 'START TRANSACTION', FIVE, 'COMMIT'),
        savepoint: limitAfter(
          'BEGIN',
          'SET LOCAL statement_timeout = 0',
          'SAVEPOINT a',
          "SET LOCAL statement_timeout = '5s'",
          'ROLLBACK TO SAVEPOINT a',
        ),
        sessionSavepoint: limitAfter(
          'BEGIN',
          'SET statement_timeout = 0',
          'SAVEPOINT a',
          FIVE,
          'ROLLBACK TO a',
          'COMMIT',
        ),
        resetAll: limitAfter('SET statement_timeout = 0', 'RESET ALL'),
        discardAll: limitAfter('SET statement_timeout = 0', 'DISCARD ALL'),
        commented: limitAfter('-- a long build\n/* twice */ SET statement_timeout = 0;'),
        parameter: limitAfter("SELECT set_config('statement_timeout', $1, false)"),
        several: limitAfter("BEGIN; SET LOCAL statement_timeout = '5s'; UPDATE a SET b = 1"),
        severalLocal: limitAfter('BEGIN; SET LOCAL statement_timeout = 0; SELECT 1', 'COMMIT'),
        severalForSession: limitAfter('SET statement_timeout = 0; SELECT 1', 'BEGIN', 'COMMIT'),
      },
      {
        role: 310_000,
        createdFunction: 310_000,
        column: 310_000,
        shorter: 310_000,
        rolledBack: 0,
        committed: 310_000,
        savepoint: 0,
        sessionSavepoint: 0,
        resetAll: 310_000,
        discardAll: 310_000,
        commented: 0,
        parameter: 0,
        several: 310_000,
        severalLocal: 310_000,
        severalForSession: 0,
      },
    );
    assert.equal(limitAfter(), 310_000);
  });

  test('[orm-t311] a setting inside quotes, a comment or a function body is none; the statements of a text count in their order', () => {
    testMatch.same(
      {
        value: limitAfter("SELECT * FROM n WHERE t = 'a; set statement_timeout = 0'"),
        doubled: limitAfter("INSERT INTO n VALUES ('it''s; set statement_timeout = 0; a')"),
        escaped: limitAfter("INSERT INTO n VALUES (E'a\\'; set statement_timeout = 0; --')"),
        name: limitAfter('SELECT 1 AS "a; set statement_timeout = 0"'),
        body: limitAfter('DO $x$ BEGIN; SET statement_timeout = 0; END $x$'),
        comment: limitAfter('SELECT 1 /* a /* b */ ; set statement_timeout = 0 */'),
        undone: limitAfter('SET statement_timeout = 0; SELECT 1; RESET statement_timeout'),
        last: limitAfter('RESET ALL; SET statement_timeout = 0'),
      },
      {
        value: 310_000,
        doubled: 310_000,
        escaped: 310_000,
        name: 310_000,
        body: 310_000,
        comment: 310_000,
        undone: 310_000,
        last: 0,
      },
    );
  });

  test('[orm-t312] a transaction that ends in its own text is over, and a COMMIT the server answers with ROLLBACK keeps nothing', async () => {
    const lift = 'SET statement_timeout = 0';
    testMatch.same(
      {
        // Outside a transaction a later ROLLBACK undoes nothing.
        endedInText: limitAfter('BEGIN; SELECT 1; COMMIT', lift, 'ROLLBACK'),
        committedInText: limitAfter('BEGIN', lift, 'SELECT 1; COMMIT', 'BEGIN', 'ROLLBACK'),
        rolledBackInText: limitAfter('BEGIN', lift, 'SELECT 1; ROLLBACK'),
        localInText: limitAfter('SET LOCAL statement_timeout = 0; SELECT 1'),
      },
      { endedInText: 0, committedInText: 0, rolledBackInText: 310_000, localInText: 310_000 },
    );
    const done = (): void => undefined;
    const failed = limitedClient((sql) => ({ command: sql === 'COMMIT' ? 'ROLLBACK' : '' }));
    for (const sql of ['BEGIN', lift, 'SELECT 1/0', 'COMMIT']) {
      failed(sql, done);
    }
    assert.equal(failed('SELECT 1', done), 310_000);
    // The same from a promise, and in a text of several statements.
    const connectionParameters = { query_timeout: 310_000 };
    let last: unknown;
    const client = {
      connectionParameters,
      query: (sql: string) => {
        last = connectionParameters.query_timeout;
        const commands = sql.split('; ').map((i) => ({ command: i === 'COMMIT' ? 'ROLLBACK' : i }));
        return Promise.resolve(commands.length === 1 ? commands[0] : commands);
      },
      end: () => Promise.resolve(),
    };
    ormPgSilence.watch(client);
    for (const sql of ['BEGIN', lift, 'SELECT 1/0; COMMIT', 'SELECT 1']) {
      await client.query(sql);
    }
    assert.equal(last, 310_000);
    // A `SET` that failed holds nothing.
    const refused = limitedClient((sql) =>
      sql === lift || sql === 'COMMIT' ? new ServiceUnavailableError() : undefined,
    );
    refused(lift, done);
    assert.equal(refused('SELECT 1', done), 310_000);
  });

  test('[orm-t308] reading a statement takes no time to speak of, whatever its length and its blanks', async () => {
    vi.useFakeTimers();
    const query = limitedClient();
    const blanks = ' '.repeat(50_000);
    const startedAt = process.hrtime.bigint();
    for (const sql of [
      LARGE_SQL,
      `${LARGE_SQL} -- statement_timeout max_execution_time`,
      `${blanks}SELECT 'statement_timeout max_execution_time'`,
      `SET statement_timeout = 5${blanks}x`,
      `SET max_execution_time = 5${blanks}x`,
      `${' '.repeat(200)}SELECT 1`,
      ...["'", '"', '`', '$', '$a', '/*', '/*!', '*/', '--', '#', ';', 'set ', "E'\\"].map(
        (part) => `statement_timeout max_execution_time ${part.repeat(50_000)}`,
      ),
    ]) {
      query(sql);
      await isCut(sql, [], 1);
    }
    const tookMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    assert.ok(tookMs < 500, `it took ${String(tookMs)} ms`);
  });
});

describe('ormMysqlSilence', () => {
  test('[orm-t294] a connection whose statement or prepare gets no answer is ended; schema work, lifted work and a statement with a timeout of its own are not cut', async () => {
    const server = await fakeMysql();
    const { host, port, user, password } = server.options;
    const pool = mysql.createPool({ host, port, user, password, connectionLimit: 1 });
    const ended: unknown[] = [];
    const guard = {
      limitMs: LIMIT_MS,
      errorOf: () => new ServiceUnavailableError(),
      onEnded: (threadId: number | undefined) => ended.push(threadId),
    };
    ormMysqlSilence.watchPool(pool, guard);
    ormMysqlSilence.watchPool(pool, guard);
    const calls = pool.promise();
    try {
      for (const silent of [() => calls.query(SILENT_SQL), () => calls.execute(SILENT_SQL)]) {
        assert.ok((await testTool.rejectionOf(silent())) instanceof ServiceUnavailableError);
        await calls.query('SELECT 1');
      }
      assert.equal(ended.length, 2);
      assert.ok(ended.every((i) => typeof i === 'number'));
      await calls.query(`ALTER TABLE n COMMENT 'leyyo-slow'`);
      await ormLimitLift.run(() => calls.query(SLOW_SQL));
      await calls.query({ sql: SLOW_SQL, timeout: 5_000 });
      assert.equal(ended.length, 2);
      const own = await testTool.rejectionOf(calls.query({ sql: SILENT_SQL, timeout: 100 }));
      testMatch.like(own, { code: 'PROTOCOL_SEQUENCE_TIMEOUT' });
      assert.equal(ended.length, 3);
      await calls.query('SET SESSION max_execution_time = 0');
      await calls.query(SLOW_SQL);
      assert.equal(ended.length, 3);
    } finally {
      await calls.end();
      await server.close();
    }
  }, 15_000);
});

describe('the limit of a MySQL session', () => {
  test('[orm-t309] a raised limit is honoured, of the session, of one statement and of MariaDB, and one set back counts again', async () => {
    vi.useFakeTimers();
    const lifted = 'SET SESSION max_execution_time = 0';
    testMatch.same(
      {
        usual: await isCut('SELECT 1'),
        raised: await isCut('SELECT 1', ['SET SESSION max_execution_time = 3600000']),
        raisedTooLittle: await isCut('SELECT 1', ['SET SESSION max_execution_time = 320000']),
        variable: await isCut('SELECT 1', ['SET @@session.max_execution_time := 3600000;']),
        global: await isCut('SELECT 1', ['SET GLOBAL max_execution_time = 0']),
        withOthers: await isCut('SELECT 1', ["SET time_zone = 'Z', max_execution_time = 0"]),
        setBack: await isCut('SELECT 1', [lifted, 'SET SESSION max_execution_time = 300000']),
        setToDefault: await isCut('SELECT 1', [lifted, 'SET max_execution_time = DEFAULT']),
        hint: await isCut('SELECT /*+ MAX_EXECUTION_TIME(3600000) */ 1'),
        afterHint: await isCut('SELECT 1', ['SELECT /*+ MAX_EXECUTION_TIME(3600000) */ 2']),
        mariadb: await isCut('SELECT 1', ['SET SESSION max_statement_time = 3600']),
        mariadbLifted: await isCut('SELECT 1', ['SET max_statement_time = 0']),
        mariadbOnce: await isCut('SET STATEMENT max_statement_time = 0 FOR DELETE FROM n'),
        commented: await isCut('/* migration 12 */ -- a\n ALTER TABLE n ADD x int'),
        text: await isCut("INSERT INTO n VALUES ('set max_execution_time = 0')"),
        value: await isCut('SELECT 1', ["SELECT 'a; set max_execution_time = 0'"]),
        valueOfMany: await isCut(
          'SELECT 1',
          ["SELECT 'a\\'; set max_execution_time = 0', `b; set max_execution_time = 0`"],
          undefined,
          true,
        ),
        hintInValue: await isCut("SELECT 'max_execution_time(0) /*+ max_execution_time(0) */'"),
        userVariable: await isCut('SELECT 1', ["SET @note = 'a, max_execution_time = 0'"]),
        oneOfMany: await isCut(
          'SELECT 1',
          ['SET foreign_key_checks = 0; # a\nSET max_execution_time = 0'],
          undefined,
          true,
        ),
        schemaWork: await isCut(
          'SET foreign_key_checks = 0; ALTER TABLE n ADD x int',
          [],
          undefined,
          true,
        ),
        schemaWorkInValue: await isCut("SELECT 'a; alter table n'", [], undefined, true),
      },
      {
        usual: true,
        raised: false,
        raisedTooLittle: true,
        variable: false,
        global: true,
        withOthers: false,
        setBack: true,
        // The global value: none unless the server has one.
        setToDefault: false,
        hint: false,
        afterHint: true,
        mariadb: false,
        mariadbLifted: false,
        mariadbOnce: false,
        commented: false,
        text: true,
        value: true,
        valueOfMany: true,
        hintInValue: true,
        userVariable: true,
        oneOfMany: false,
        schemaWork: false,
        schemaWorkInValue: true,
      },
    );
    assert.equal(vi.getTimerCount(), 0);
  });
});

describe('the thread of an ended MySQL connection', () => {
  const connectAttributes = ormMysqlSilence.attributesOf({ app: 'shop', leyyo_pool: 'own' });
  const pool = connectAttributes['leyyo_pool'];
  /** Whether thread 7 is ended when the server answers with this thread and asker. */
  const isEnded = async (
    thread: object,
    asker: object = {},
    options: {
      readonly told?: number;
      readonly twice?: boolean;
      readonly openedAfterMs?: number;
      readonly refusal?: number;
    } = {},
  ): Promise<boolean> => {
    const statements: string[] = [];
    const known = {
      user: 'app',
      host: '10.0.0.1:40000',
      command: 'Query',
      seconds: 0,
      pool,
      asker: 9,
    };
    const killer = {
      threadId: options.told ?? 9,
      destroy: () => undefined,
      connect: (done: (e: unknown) => void) => {
        setTimeout(done, options.openedAfterMs ?? 0, null);
      },
      query: ({ sql }: { sql: string }, _values: unknown, done: (...i: unknown[]) => void) => {
        statements.push(sql);
        if (options.refusal !== undefined && sql.includes('session_account_connect_attrs')) {
          done(Object.assign(new ServiceUnavailableError(), { errno: options.refusal }));
          return;
        }
        done(null, [
          { id: 7, ...known, ...thread },
          { id: 9, ...known, ...asker },
        ]);
      },
    };
    const opened: EventEmitter[] = [];
    const open = () => {
      const stream = Object.assign(new EventEmitter(), { destroy: () => undefined });
      opened.push(stream);
      const connection = {
        threadId: 7,
        stream,
        config: { connectAttributes },
        destroy: () => undefined,
        execute: () => undefined,
        query: (...args: unknown[]) => args.length,
      };
      ormMysqlSilence.watch(connection, {
        limitMs: 3_000,
        errorOf: () => new ServiceUnavailableError(),
        connect: () => killer,
      });
      return connection;
    };
    const watched = open();
    if (options.twice === true) {
      open();
    }
    const cut = new Promise((resolve) => {
      watched.query('CALL p()', resolve);
    });
    await vi.advanceTimersByTimeAsync(3_000);
    assert.ok((await cut) instanceof ServiceUnavailableError);
    await vi.advanceTimersByTimeAsync((options.openedAfterMs ?? 0) + 1);
    for (const stream of opened) {
      stream.emit('close');
    }
    return statements.includes('KILL CONNECTION ?');
  };

  test('[orm-t318] it is ended only when it is known to be that of the connection', async () => {
    vi.useFakeTimers();
    const none = { pool: null };
    testMatch.same(
      {
        attributes: Object.keys(connectAttributes),
        ownPool: await isEnded({}),
        otherPool: await isEnded({ pool: 'other', seconds: 60 }),
        noPool: await isEnded({ pool: null, seconds: 60 }),
        idle: await isEnded({ command: 'Sleep' }),
        idsOfProxy: await isEnded({}, {}, { told: 1_000 }),
        idOfTwo: await isEnded({}, {}, { twice: true }),
        afterIdOfTwo: await isEnded({}),
        unknownLong: await isEnded({ ...none, seconds: '3' }, none),
        unknownShort: await isEnded({ ...none, seconds: 2 }, none),
        unknownOtherUser: await isEnded({ ...none, seconds: 60, user: 'other' }, none),
      },
      {
        // Ours comes first: the server keeps only so many bytes of them.
        attributes: ['leyyo_pool', 'app'],
        ownPool: true,
        otherPool: false,
        noPool: false,
        idle: false,
        idsOfProxy: false,
        idOfTwo: false,
        afterIdOfTwo: true,
        unknownLong: true,
        unknownShort: false,
        unknownOtherUser: false,
      },
    );
  });

  test('[orm-t321] the time its connection took to open counts, a thread from another address and a server without the view of the attributes fall back to the time', async () => {
    vi.useFakeTimers();
    const none = { pool: null };
    const elsewhere = { pool: null, host: '10.0.0.2:40000' };
    testMatch.same(
      {
        // The ended one runs on meanwhile: 3 s and the 4 s its killer took.
        lateShort: await isEnded({ ...none, seconds: 6 }, none, { openedAfterMs: 4_000 }),
        lateLong: await isEnded({ ...none, seconds: 7 }, none, { openedAfterMs: 4_000 }),
        elsewhereShort: await isEnded({ ...elsewhere, seconds: 2 }),
        elsewhereLong: await isEnded({ ...elsewhere, seconds: 3 }),
        elsewhereOther: await isEnded({ ...elsewhere, pool: 'other', seconds: 60 }),
        noView: await isEnded({ ...none, seconds: 3 }, none, { refusal: 1142 }),
        noViewShort: await isEnded({ ...none, seconds: 2 }, none, { refusal: 1146 }),
        otherRefusal: await isEnded({ ...none, seconds: 60 }, none, { refusal: 1064 }),
      },
      {
        lateShort: false,
        lateLong: true,
        elsewhereShort: false,
        elsewhereLong: true,
        elsewhereOther: false,
        noView: true,
        noViewShort: false,
        otherRefusal: false,
      },
    );
  });
});

/** What a connection of mysql2 was opened with, without its database. */
const connectOptionsOf = (connection: mysql.Connection): Record<string, unknown> => ({
  ...(connection as unknown as { config: Record<string, unknown> }).config,
  database: undefined,
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('MySQL server', () => {
  /** A connection to the server; `orm-t310` in a statement tells it from those of others. */
  const connect = (options: object = {}): mysql.Connection => {
    const env = testTool.envOf('SQL_MYSQL');
    return mysql.createConnection({
      host: env['host'] ?? '',
      port: Number(env['port']),
      user: env['user'] ?? '',
      password: env['password'] ?? '',
      connectAttributes: ormMysqlSilence.attributesOf(),
      ...options,
    });
  };
  const errorOf = (): Error => new ServiceUnavailableError();
  const unanswered: (sql: string, done: (e: unknown) => void) => void = () => undefined;
  /** Cuts `sql` on a connection that ran `before`; whether its thread is gone within a second. */
  const isStopped = async (before: readonly string[], sql: string): Promise<boolean> => {
    const watched = connect();
    const looking = connect();
    ormMysqlSilence.watch(watched, {
      limitMs: 2_500,
      errorOf,
      connect: (options) => mysql.createConnection(options),
    });
    try {
      for (const statement of ['SELECT 1', ...before]) {
        await watched.promise().query(statement);
      }
      const { threadId } = watched;
      const running = async (): Promise<number> => {
        const [rows] = await looking
          .promise()
          .query(
            "SELECT id FROM information_schema.processlist WHERE id = ? AND command = 'Query'",
            [threadId],
          );
        return (rows as unknown[]).length;
      };
      const cut = testTool.rejectionOf(watched.promise().query(sql));
      await testTool.settle(500);
      assert.equal(await running(), 1);
      assert.ok((await cut) instanceof ServiceUnavailableError);
      // The server itself ends it only later, when it finds the client gone.
      for (let tries = 0; tries < 20; tries += 1) {
        if ((await running()) === 0) {
          return true;
        }
        await testTool.settle(50);
      }
      return false;
    } finally {
      looking.destroy();
    }
  };

  /**
   * Cuts a connection of another pool (`hasAttributes`: which the server knows) whose id a stranger has on
   * this one, running since `startsAfterMs`; whether the stranger is kept.
   */
  const isStrangerKept = async (
    hasAttributes: boolean,
    startsAfterMs: number,
  ): Promise<boolean> => {
    const stranger = connect();
    stranger.on('error', () => undefined);
    await stranger.promise().query('SELECT 1');
    let killer: mysql.Connection | undefined;
    const watched = {
      threadId: stranger.threadId,
      config: {
        ...connectOptionsOf(stranger),
        connectAttributes: hasAttributes ? ormMysqlSilence.attributesOf() : undefined,
      },
      execute: () => undefined,
      destroy: () => undefined,
      query: unanswered,
    };
    ormMysqlSilence.watch(watched, {
      limitMs: 3_500,
      errorOf,
      connect: (options) => (killer = mysql.createConnection(options)),
    });
    const cut = new Promise((resolve) => {
      watched.query('SELECT 1', resolve);
    });
    await testTool.settle(startsAfterMs);
    const slept = stranger
      .promise()
      .query('SELECT SLEEP(6)')
      .then(
        () => true,
        () => false,
      );
    assert.ok((await cut) instanceof ServiceUnavailableError);
    const isKept = await slept;
    assert.ok(killer !== undefined);
    stranger.destroy();
    return isKept;
  };

  test('[orm-t310] the statement of an ended connection is stopped on the server', async () => {
    assert.ok(await isStopped([], 'DO SLEEP(20)'));
  }, 15_000);

  test('[orm-t314] also when the connection changed its database (USE)', async () => {
    assert.ok(await isStopped(['USE mysql'], 'DO SLEEP(20)'));
  }, 15_000);

  test('[orm-t315] also a procedure of short statements, each of which starts the time of the thread again', async () => {
    const admin = connect({ database: testTool.envOf('SQL_MYSQL')['database'] }).promise();
    try {
      await admin.query('DROP PROCEDURE IF EXISTS orm_t315');
      await admin.query(
        'CREATE PROCEDURE orm_t315() BEGIN DECLARE n INT DEFAULT 0; WHILE n < 30 DO DO SLEEP(0.6); SET n = n + 1; END WHILE; END',
      );
      const { database } = testTool.envOf('SQL_MYSQL');
      assert.ok(await isStopped([`USE \`${String(database)}\``], 'CALL orm_t315()'));
    } finally {
      await admin.query('DROP PROCEDURE IF EXISTS orm_t315');
      await admin.end();
    }
  }, 20_000);

  test('[orm-t313] a thread with the id of the ended connection of another pool of the same user is kept, however long it runs', async () => {
    assert.equal(await isStrangerKept(true, 0), true);
  }, 30_000);

  test('[orm-t316] a thread with that id is kept when the server knows no pool and it runs for a shorter time', async () => {
    assert.equal(await isStrangerKept(false, 3_300), true);
  }, 30_000);

  test('[orm-t317] a thread with that id is ended when the server knows no pool and it runs for as long', async () => {
    assert.equal(await isStrangerKept(false, 0), false);
  }, 30_000);
});

describe('ormOracleStall', () => {
  test('[orm-t295] a call past its callTimeout fails a second later, and its connection is dropped and never used again', async () => {
    vi.useFakeTimers();
    const closed: unknown[] = [];
    const calls: string[] = [];
    const connection = () => ({
      callTimeout: 0,
      execute: (sql: string) => {
        calls.push(sql);
        return sql === 'wait' ? new Promise(() => undefined) : Promise.resolve(sql);
      },
      executeMany: () => Promise.resolve(),
      commit: () => Promise.resolve(),
      rollback: () => Promise.resolve(calls.push('rollback')),
      isHealthy: () => true,
      close: (options?: unknown) => Promise.resolve(void closed.push(options)),
    });
    type Session = ReturnType<typeof connection>;
    const pool = {
      getConnection: (done?: (e: unknown, session?: Session) => void): Promise<Session> => {
        const session = connection();
        done?.(null, session);
        return Promise.resolve(session);
      },
    };
    ormOracleStall.watchPool(pool, 500, () => new ServiceUnavailableError());
    const viaCallback = await new Promise<Session | undefined>((resolve) => {
      void pool.getConnection((_e, session) => {
        resolve(session);
      });
    });
    assert.equal(viaCallback?.callTimeout, 500);
    const session = await pool.getConnection();
    assert.equal(await session.execute('one'), 'one');
    const waiting = testTool.rejectionOf(session.execute('wait'));
    await vi.advanceTimersByTimeAsync(1_499);
    assert.equal(session.isHealthy(), true);
    await vi.advanceTimersByTimeAsync(1);
    assert.ok((await waiting) instanceof ServiceUnavailableError);
    assert.ok((await testTool.rejectionOf(session.rollback())) instanceof ServiceUnavailableError);
    assert.equal(session.isHealthy(), false);
    await session.close();
    testMatch.same(closed, [{ drop: true }]);
    testMatch.same(calls, ['one', 'wait']);
  });
});
