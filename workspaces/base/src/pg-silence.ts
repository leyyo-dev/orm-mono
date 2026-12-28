import { logger } from '@leyyo/core';
import { ormLimitLift } from './limit-lift.ts';
import { PgLimits } from './pg-limits.ts';
import { ormSqlType } from './sql-type.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('OrmPgSilence'));

/** pg's error for a statement past its `query_timeout`. */
const SILENT_MESSAGE = 'Query read timeout';

/** What the guard uses of a client of `pg`. */
interface PgClient {
  /** Read by pg when a statement is given to it. */
  readonly connectionParameters?: { query_timeout?: unknown };
  query(...args: unknown[]): unknown;
  end(): Promise<void>;
}

/** What it uses of a pool of `pg`. */
interface PgPool {
  on(event: 'acquire', listener: (client: PgClient) => void): unknown;
}

/**
 * Ends a client of `pg` whose statement ran out of `query_timeout`. pg gives the error and goes on
 * waiting for the answer, so a `ROLLBACK` would wait behind the lost statement, and a client given
 * back to the pool would hang the next caller. An ended client refuses at once, the pool drops it,
 * and the server rolls back when it finds the connection gone.
 *
 * `query_timeout` is there for a silent server, so it rises with a `statement_timeout` that a
 * statement sets (`SET LOCAL statement_timeout = 0`: none until the transaction ends), and work of
 * `ormLimitLift` has none. It never falls below that of the connection, and there is none where the
 * limit is not readable (a bound value) and for a text of several statements that sets it.
 */
export interface OrmPgSilence {
  /** Watches one client; does nothing for one it watches already. */
  watch(client: object): void;
  /** Watches every client a pool gives out, also those it holds already. */
  watchPool(pool: object): void;
}

class OrmPgSilenceImpl implements OrmPgSilence {
  private readonly _watched = new WeakSet();
  private readonly _limits = new WeakMap<object, PgLimits>();

  watch(client: object): void {
    const known = this._limits.get(client);
    if (known !== undefined) {
      // Given out again: no transaction outlives a checkout.
      known.release();
      return;
    }
    const limits = new PgLimits();
    this._limits.set(client, limits);
    const pg = client as PgClient;
    const query = this._limited(pg, limits);
    const ended = (e: unknown): void => {
      if (e instanceof Error && e.message === SILENT_MESSAGE) {
        pg.end().catch((closing: unknown) => {
          log.warn('A PostgreSQL connection that fell silent did not close', closing);
        });
      }
    };
    pg.query = (...args) => {
      const callback = args.at(-1);
      if (typeof callback === 'function') {
        const own = callback as (...given: unknown[]) => unknown;
        return query(...args.slice(0, -1), (...given: unknown[]) => {
          ended(given[0]);
          return own(...given);
        });
      }
      const running = query(...args);
      if (running instanceof Promise) {
        // Beside the caller's own handling, which gets the same rejection.
        running.catch(ended);
      }
      return running;
    };
  }

  /** `query` of a client, with its `query_timeout` as the session and the running work have it. */
  private _limited(pg: PgClient, limits: PgLimits): PgClient['query'] {
    const query = pg.query.bind(pg);
    const { connectionParameters: params } = pg;
    if (params === undefined) {
      return query;
    }
    return (...args) => {
      const { limitMs, settle } = limits.send(this._textOf(args[0]));
      const usual = params.query_timeout;
      const raised = ormLimitLift.isLifted ? Infinity : limitMs;
      if (raised !== 0 && usual) {
        params.query_timeout = this._waitOf(raised, Number(usual));
      }
      try {
        return settle === undefined ? query(...args) : this._settled(query, args, settle);
      } finally {
        params.query_timeout = usual;
      }
    };
  }

  /** Runs a statement whose answer `settle` gets first, before the caller sends the next one. */
  private _settled(
    query: PgClient['query'],
    args: readonly unknown[],
    settle: (e: unknown, result: unknown) => void,
  ): unknown {
    const callback = args.at(-1);
    if (typeof callback === 'function') {
      const own = callback as (...given: unknown[]) => unknown;
      return query(...args.slice(0, -1), (...given: unknown[]) => {
        settle(given[0], given[1]);
        return own(...given);
      });
    }
    const running = query(...args);
    if (running instanceof Promise) {
      running.then(
        (result: unknown) => {
          settle(undefined, result);
        },
        (e: unknown) => {
          settle(e ?? true, undefined);
        },
      );
    }
    return running;
  }

  /** The client's limit for a `statement_timeout`; `0` (none) for one of `Infinity`. */
  private _waitOf(statementTimeoutMs: number, usual: number): number {
    return statementTimeoutMs === Infinity
      ? 0
      : Math.max(usual, ormSqlType.queryTimeoutOf({ statementTimeoutMs }).query_timeout ?? 0);
  }

  private _textOf(statement: unknown): string {
    const text =
      typeof statement === 'object' && statement !== null
        ? (statement as { text?: unknown }).text
        : statement;
    return typeof text === 'string' ? text : '';
  }

  watchPool(pool: object): void {
    if (this._watched.has(pool)) {
      return;
    }
    this._watched.add(pool);
    (pool as PgPool).on('acquire', (client) => {
      this.watch(client);
    });
  }
}

/** The guard of the adapters against a PostgreSQL server that stops answering. */
export const ormPgSilence: OrmPgSilence = new OrmPgSilenceImpl();
