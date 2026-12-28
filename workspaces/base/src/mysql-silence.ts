import { randomUUID } from 'node:crypto';
import { logger } from '@leyyo/core';
import { OrmCallWatch } from './call-watch.ts';
import { ormLimitLift } from './limit-lift.ts';
import { ormSqlType } from './sql-type.ts';
import { statementText } from './statement-text.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('OrmMysqlSilence'));

/** The code of mysql2 for a statement that ran past its own `timeout`. */
const STATEMENT_TIMEOUT = 'PROTOCOL_SEQUENCE_TIMEOUT';

/** The calls of a connection that wait for the server. */
const CALLS = ['query', 'execute'] as const;

/** Schema work: it runs as long as the table is large, and `max_execution_time` never ends it. */
const SCHEMA_WORK = /^(?:alter|create|drop|truncate|rename|optimize)\b/i;
/** A cheap look first; `max_statement_time` is MariaDB's, in seconds. */
const MENTIONS_LIMIT = /max_execution_time|max_statement_time/i;
/** A statement that only sets the limit of the session. */
const SETS_LIMIT =
  /^set\s+(?:session\s+|local\s+|@@(?:(?:session|local)\.)?)?max_(execution|statement)_time\s*:?=\s*(?:(\d+(?:\.\d+)?)|default)$/i;
/** One that sets it among others; one for sessions to come (`GLOBAL`) is none. */
const SETS_AMONG =
  /(?:^set|,)\s*(?:session\s+|local\s+|@@(?:(?:session|local)\.)?)?`?max_(?:execution|statement)_time`?\s*:?=/i;
/** The quoted values of a `SET`. */
const QUOTED = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/gs;
/** MariaDB's limit of one statement. */
const LIMITS_ONE = /^set\s+statement\s[^]*?\bmax_statement_time\s*=/i;
const ONE_VALUE = /^\s*(\d+(?:\.\d+)?)\s*(?:,|\bfor\b)/i;
/** MySQL's: the hint of a `SELECT`. */
const LIMIT_HINT = /max_execution_time\s*\(\s*(\d+)\s*\)/i;
/** How much of a statement is read: one that sets a limit is short. */
const HEAD_LENGTH = 400;

/** The attribute every connection of a pool tells the server when it logs in: whose it is. */
const POOL_ATTRIBUTE = 'leyyo_pool';

/** The thread to end and the thread that asks, each with its pool when `attributes` joins it. */
const threadsOf = (pool: string, attributes: string): string =>
  `SELECT p.ID AS id, p.USER AS user, p.HOST AS host, p.COMMAND AS command, p.TIME AS seconds,
  ${pool} AS pool, CONNECTION_ID() AS asker
  FROM information_schema.PROCESSLIST p ${attributes}
  WHERE p.ID IN (?, CONNECTION_ID())`;
/** The view of the attributes holds those of the same user and client host and needs no right. */
const THREADS = threadsOf(
  'a.ATTR_VALUE',
  `LEFT JOIN performance_schema.session_account_connect_attrs a
    ON a.PROCESSLIST_ID = p.ID AND a.ATTR_NAME = '${POOL_ATTRIBUTE}'`,
);
/** For a server without that view, or one that refuses it. */
const THREADS_ONLY = threadsOf('NULL', '');
/** ER_DBACCESS_DENIED_ERROR, ER_TABLEACCESS_DENIED_ERROR, ER_NO_SUCH_TABLE: the view is not there. */
const NO_VIEW: readonly unknown[] = [1044, 1142, 1146];

/** A row of `THREADS`. */
interface ThreadRow {
  readonly id: number | string;
  readonly user: string;
  readonly host: string;
  readonly command: string;
  readonly seconds: number | string;
  readonly pool: string | null;
  readonly asker: number | string;
}

/** The threads of the open connections of one pool. */
interface PoolThreads {
  readonly open: Map<number, object>;
  /** The ids two of them had at once, on two servers behind a balancer: such an id says nothing. */
  readonly shared: Set<number>;
}

/** How long the connection that stops a statement may take, in milliseconds. */
const KILL_TIMEOUT_MS = 5_000;
/** `ER_NO_SUCH_THREAD`: the statement and its connection ended already. */
const NO_SUCH_THREAD = 1094;
/** The settings of a connection the one that stops its statement is opened with. */
const CONNECT_OPTIONS = [
  'host',
  'port',
  'socketPath',
  'localAddress',
  'user',
  'password',
  'password2',
  'password3',
  'passwordSha1',
  'ssl',
  'connectAttributes',
  'authPlugins',
  'authSwitchHandler',
  'enableCleartextPlugin',
] as const;

/** What the guard uses of a connection of mysql2 (its callback API). */
interface MysqlConnection {
  readonly threadId?: number;
  /** What it was opened with. */
  readonly config?: Readonly<Record<string, unknown>>;
  readonly stream?: {
    destroy(): void;
    once?(event: 'close', listener: () => void): unknown;
  };
  query(...args: unknown[]): unknown;
  execute(...args: unknown[]): unknown;
  destroy(): void;
  on?(event: 'error', listener: () => void): unknown;
}

/** A connection opened to end a thread. */
interface MysqlKiller extends MysqlConnection {
  /** Calls back when the connection is open, or with why it is not. */
  connect(done: (e: unknown) => void): unknown;
}

/** What it uses of a pool of mysql2; the promise pool passes the event on. */
interface MysqlPool {
  on(event: 'acquire', listener: (connection: MysqlConnection) => void): unknown;
}

/** The limit of a watched connection. */
export interface OrmMysqlSilenceLimit {
  /** How long a statement may stay without an answer, in milliseconds; `0` for no limit. */
  readonly limitMs: number;
  /** The error its caller gets. */
  readonly errorOf: () => Error;
  /** Called after the connection was ended, with its id on the server and how long its call ran. */
  readonly onEnded?: (threadId: number | undefined, ranMs: number) => void;
  /**
   * Opens a connection (`createConnection` of the mysql2 the adapter runs on). With it the
   * statement of an ended connection is stopped on the server (`KILL CONNECTION`), over a connection
   * with the settings of the ended one; without it the statement may run on, and take effect.
   */
  readonly connect?: (options: Record<string, unknown>) => object;
}

/**
 * Ends a connection of mysql2 whose statement got no answer within the limit: a server that fell
 * silent, or a write, which `max_execution_time` of MySQL does not limit. mysql2 has a `timeout`
 * per statement only; it does not cover the prepare of `execute`, and the statement stays the
 * connection's current command, so a `ROLLBACK` or the next caller of the pool would wait behind
 * it. An ended connection refuses at once and leaves the pool, and the server rolls back when it
 * finds the connection gone.
 *
 * A statement with a `timeout` of its own keeps it; its connection is ended when it runs out. A
 * statement without a callback (a stream) has no limit: it would count the time of its reader. Nor
 * have schema work (`ALTER TABLE`, ...) and the work of `ormLimitLift`. The limit rises with the one
 * a statement sets (`SET SESSION max_execution_time = 0`: none, a hint, MariaDB's
 * `max_statement_time`), and one that is not readable lifts it.
 */
export interface OrmMysqlSilence {
  /** Watches one connection; does nothing for one it watches already. */
  watch(connection: object, limit: OrmMysqlSilenceLimit): void;
  /** Watches every connection a pool gives out, also those it holds already. */
  watchPool(pool: object, limit: OrmMysqlSilenceLimit): void;
  /**
   * The `connectAttributes` of a new pool: `own` and an id of the pool. With it a cut statement is
   * told from those of others who have the same thread id on another server; it costs no statement.
   */
  attributesOf(own?: unknown): Record<string, unknown>;
}

class OrmMysqlSilenceImpl implements OrmMysqlSilence {
  private readonly _watched = new WeakSet();
  private readonly _pools = new Map<string, PoolThreads>();

  attributesOf(own?: unknown): Record<string, unknown> {
    // Ours comes first: the server keeps only the first bytes of them all.
    return Object.fromEntries([
      [POOL_ATTRIBUTE, randomUUID()],
      ...Object.entries(own ?? {}).filter(([name]) => name !== POOL_ATTRIBUTE),
    ]);
  }

  watch(connection: object, limit: OrmMysqlSilenceLimit): void {
    if (this._watched.has(connection)) {
      return;
    }
    this._watched.add(connection);
    const mysql = connection as MysqlConnection;
    const threads = limit.connect === undefined ? undefined : this._noteThread(mysql);
    const watch = new OrmCallWatch(limit.limitMs, (ranMs) => {
      const { threadId, stream } = mysql;
      mysql.destroy();
      // `destroy` of mysql2 ends only the write side of the socket.
      stream?.destroy();
      limit.onEnded?.(threadId, ranMs);
      if (limit.connect !== undefined && threadId !== undefined) {
        this._kill(limit.connect, { threadId, threads, ranMs, config: mysql.config ?? {} });
      }
    });
    // The limit statements set for the session, in milliseconds; `Infinity`: none.
    let session = 0;
    for (const name of CALLS) {
      const call = mysql[name].bind(mysql);
      mysql[name] = (...args) => {
        // The pool gives `query` a command it made, which holds the callback.
        const [first] = args;
        const command = this._isCommand(first) ? first : undefined;
        const callback = command?.onResult ?? args.at(-1);
        if (typeof callback !== 'function') {
          return call(...args);
        }
        const own = callback as (...given: unknown[]) => unknown;
        const sql = this._sqlOf(first);
        // Without the option the server takes a text for one statement.
        const statements =
          mysql.config?.['multipleStatements'] === true
            ? statementText.statementsOf(sql, 'mysql')
            : [statementText.startOf(sql, 'mysql').replace(/;\s*$/, '')];
        const set = this._limitsOf(sql, statements);
        const before = session;
        session = set.session ?? session;
        const noted = session;
        const isFree =
          ormLimitLift.isLifted ||
          statements.some((i) => SCHEMA_WORK.test(i)) ||
          this._hasTimeout(first);
        const done = watch.add(
          () => {
            own(limit.errorOf());
          },
          isFree
            ? Infinity
            : Math.max(limit.limitMs, this._waitOf(session), this._waitOf(set.one ?? 0)),
        );
        const answered = (...given: unknown[]): unknown => {
          const { ranMs } = watch;
          if (!done()) {
            return undefined;
          }
          if ((given[0] as { code?: unknown } | null | undefined)?.code === STATEMENT_TIMEOUT) {
            watch.end(ranMs);
          }
          if (given[0] instanceof Error && session === noted) {
            // A `SET` that failed set nothing; of several nobody knows which ran.
            session = statements.length > 1 ? Math.max(before, noted) : before;
          }
          return own(...given);
        };
        if (command === undefined) {
          return call(...args.slice(0, -1), answered);
        }
        command.onResult = answered;
        return call(...args);
      };
    }
  }

  watchPool(pool: object, limit: OrmMysqlSilenceLimit): void {
    if (this._watched.has(pool)) {
      return;
    }
    this._watched.add(pool);
    (pool as MysqlPool).on('acquire', (connection) => {
      this.watch(connection, limit);
    });
  }

  /** The limits statements set, in milliseconds (`0`: the usual one, `Infinity`: none). */
  private _limitsOf(
    sql: string,
    statements: readonly string[],
  ): { readonly session?: number; readonly one?: number } {
    if (!MENTIONS_LIMIT.test(sql)) {
      return {};
    }
    let session: number | undefined;
    let one = 0;
    for (const statement of statements) {
      const head = statement.slice(0, HEAD_LENGTH);
      const limited = LIMITS_ONE.exec(head);
      if (limited === null) {
        session = this._sessionOf(head) ?? session;
      } else {
        const value = ONE_VALUE.exec(head.slice(limited[0].length))?.[1];
        one = Math.max(one, this._timeOf(value, 1_000));
      }
    }
    if (LIMIT_HINT.test(sql)) {
      for (const hint of statementText.hintsOf(sql)) {
        const value = LIMIT_HINT.exec(hint)?.[1];
        one = Math.max(one, value === undefined ? 0 : this._timeOf(value, 1));
      }
    }
    return session === undefined
      ? { one }
      : { session, one: statements.length > 1 ? Infinity : one };
  }

  /** The limit a `SET` gives the session; `undefined` for another statement. */
  private _sessionOf(head: string): number | undefined {
    const [, kind, value] = SETS_LIMIT.exec(head.trimEnd()) ?? [];
    if (kind !== undefined) {
      // `DEFAULT` is the global value: none unless the server has one, which is not known here.
      return this._timeOf(value, kind.toLowerCase() === 'statement' ? 1_000 : 1);
    }
    return /^set\s/i.test(head) && SETS_AMONG.test(head.replaceAll(QUOTED, "''"))
      ? Infinity
      : undefined;
  }

  private _timeOf(value: string | undefined, unitMs: number): number {
    const ms = Math.ceil(Number(value ?? 0) * unitMs);
    return ms === 0 ? Infinity : ms;
  }

  /** How long the client waits for a limit of the server, as for that of the settings. */
  private _waitOf(statementTimeoutMs: number): number {
    return statementTimeoutMs === 0 || statementTimeoutMs === Infinity
      ? statementTimeoutMs
      : (ormSqlType.queryTimeoutOf({ statementTimeoutMs }).query_timeout ?? 0);
  }

  /** The pool a connection told the server it belongs to. */
  private _poolOf(config: Readonly<Record<string, unknown>> | undefined): string | undefined {
    const attributes = config?.['connectAttributes'] as Record<string, unknown> | undefined;
    const pool = attributes?.[POOL_ATTRIBUTE];
    return typeof pool === 'string' ? pool : undefined;
  }

  /** Notes the thread of a connection with those of its pool, until it closes. */
  private _noteThread({ threadId, stream, config }: MysqlConnection): PoolThreads | undefined {
    const pool = this._poolOf(config);
    if (pool === undefined || typeof threadId !== 'number' || stream?.once === undefined) {
      return undefined;
    }
    const threads = this._pools.get(pool) ?? { open: new Map(), shared: new Set() };
    this._pools.set(pool, threads);
    if (threads.open.has(threadId)) {
      threads.shared.add(threadId);
    }
    threads.open.set(threadId, stream);
    stream.once('close', () => {
      if (threads.open.get(threadId) === stream) {
        threads.open.delete(threadId);
      }
      if (threads.open.size === 0 && this._pools.get(pool) === threads) {
        this._pools.delete(pool);
      }
    });
    return threads;
  }

  /**
   * Whether the thread is the one of the ended connection, by what `THREADS` answered. Ids are
   * counted per server, and the new connection may reach another one (after a failover, behind a
   * balancer), where the id is somebody else's.
   */
  private _isOwnThread(
    answer: unknown,
    asked: {
      readonly threadId: number;
      readonly ranMs: number;
      readonly pool: string | undefined;
      /** The id the connection that asks was told at its login. */
      readonly askerId: number | undefined;
    },
  ): boolean {
    const rows = Array.isArray(answer) ? (answer as ThreadRow[]) : [];
    const asker = rows.find((r) => Number(r.id) === Number(r.asker));
    const thread = rows.find((r) => Number(r.id) === asked.threadId);
    if (
      asker === undefined ||
      thread === undefined ||
      // A proxy tells ids of its own at the login: ours means nothing on the server.
      Number(asker.asker) !== asked.askerId ||
      !['Query', 'Execute'].includes(thread.command)
    ) {
      return false;
    }
    const hostOf = ({ host }: ThreadRow): string => host.replace(/:\d+$/, '');
    // From another address (a NAT with several, two balancers) the view hides the attributes.
    if (
      asked.pool !== undefined &&
      asker.pool === asked.pool &&
      (thread.pool !== null || hostOf(thread) === hostOf(asker))
    ) {
      return thread.pool === asked.pool;
    }
    // The server keeps no attributes, or the pool has none. The time starts again with every
    // statement of a procedure, so a long one is not found here.
    return thread.user === asker.user && Number(thread.seconds) >= Math.floor(asked.ranMs / 1_000);
  }

  /** Ends the thread of an ended connection on the server; a failure is only logged. */
  private _kill(
    connect: NonNullable<OrmMysqlSilenceLimit['connect']>,
    ended: {
      readonly threadId: number;
      readonly threads: PoolThreads | undefined;
      readonly ranMs: number;
      readonly config: Readonly<Record<string, unknown>>;
    },
  ): void {
    const { threadId, threads, ranMs, config } = ended;
    const options: Record<string, unknown> = { connectTimeout: KILL_TIMEOUT_MS };
    for (const name of CONNECT_OPTIONS) {
      if (config[name] !== undefined && config[name] !== false) {
        options[name] = config[name];
      }
    }
    const failed = (e: unknown): void => {
      log.warn('A MySQL statement that got no answer could not be stopped on the server', e, {
        threadId,
      });
    };
    const cutAt = performance.now();
    let killer: MysqlKiller;
    try {
      killer = connect(options) as MysqlKiller;
    } catch (e) {
      failed(e);
      return;
    }
    // Its command fails by itself; without a listener the event would end the process.
    killer.on?.('error', () => undefined);
    const run = (
      sql: string,
      values: readonly unknown[],
      done: (e: unknown, rows: unknown) => void,
    ): void => {
      killer.query({ sql, timeout: KILL_TIMEOUT_MS }, values, done);
    };
    const close = (): void => {
      killer.destroy();
      killer.stream?.destroy();
    };
    const decide = (rows: unknown, runMs: number): void => {
      const asked = {
        threadId,
        ranMs: runMs,
        pool: this._poolOf(config),
        askerId: killer.threadId,
      };
      if (threads?.shared.has(threadId) === true || !this._isOwnThread(rows, asked)) {
        close();
        log.warn(
          'A MySQL statement that got no answer was not stopped: it ended already, or its thread is not known to be ours and it may still run',
          { threadId },
        );
        return;
      }
      // `KILL QUERY` ends only the present step of a procedure, which then goes on.
      run('KILL CONNECTION ?', [threadId], (refused) => {
        close();
        if (refused instanceof Error && (refused as { errno?: unknown }).errno !== NO_SUCH_THREAD) {
          failed(refused);
        }
      });
    };
    const look = (sql: string, runMs: number): void => {
      run(sql, [threadId], (e, rows) => {
        if (!(e instanceof Error)) {
          decide(rows, runMs);
        } else if (sql === THREADS && NO_VIEW.includes((e as { errno?: unknown }).errno)) {
          look(THREADS_ONLY, runMs);
        } else {
          close();
          failed(e);
        }
      });
    };
    killer.connect((e) => {
      if (e instanceof Error) {
        close();
        failed(e);
        return;
      }
      // The statement runs on while this connection opens: a thread that ran only as long as the
      // limit by then is another's.
      look(THREADS, ranMs + performance.now() - cutAt);
    });
  }

  private _isCommand(statement: unknown): statement is { onResult?: unknown } {
    return typeof statement === 'object' && statement !== null && 'onResult' in statement;
  }

  private _sqlOf(statement: unknown): string {
    const sql =
      typeof statement === 'object' && statement !== null
        ? (statement as { sql?: unknown }).sql
        : statement;
    return typeof sql === 'string' ? sql : '';
  }

  private _hasTimeout(statement: unknown): boolean {
    return (
      typeof statement === 'object' &&
      statement !== null &&
      Number((statement as { timeout?: unknown }).timeout) > 0
    );
  }
}

/** The guard of the adapters against a MySQL or MariaDB server that stops answering. */
export const ormMysqlSilence: OrmMysqlSilence = new OrmMysqlSilenceImpl();
