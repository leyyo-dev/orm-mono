import { logger } from '@leyyo/core';
import { OrmCallWatch } from './call-watch.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('OrmOracleStall'));

/** How long after its `callTimeout` node-oracledb may take to end a call by itself. */
const BREAK_GRACE_MS = 1000;

/** The calls of a connection that wait for the server. */
const CALLS = ['execute', 'executeMany', 'commit', 'rollback'] as const;

/** What the guard uses of a connection of node-oracledb. */
interface OracleConnection extends Record<(typeof CALLS)[number], (...args: unknown[]) => unknown> {
  callTimeout: number;
  close(...args: unknown[]): unknown;
  isHealthy(): boolean;
}

/**
 * Limits every call of a connection of node-oracledb to the statement timeout. Its `callTimeout`
 * asks the server to break the call, and a statement that waits for a locked row does not answer
 * (23ai, thin mode): the caller would wait as long as the lock is held. A call that outlives the
 * `callTimeout` by a second therefore fails here, and its connection is dropped, not given back to
 * its pool; no `ROLLBACK` is asked of it, the server rolls back when the session ends.
 *
 * The limit is that of the whole statement, with the fetch of its rows; `callTimeout` alone counts
 * each round trip. The place of a dropped session in its pool comes back only when the server ends
 * the call: `close` waits for it, and node-oracledb has no public way to end the socket.
 */
export interface OrmOracleStall {
  /**
   * Sets the `callTimeout` of a connection (`0`: none) and watches its calls; `errorOf` makes the
   * error of a call that outlived it. A pool of node-oracledb gives a new object at every checkout,
   * so each one is watched.
   */
  watch(connection: object, timeoutMs: number, errorOf: () => Error): void;
  /** Watches every connection a pool gives out (`getConnection`, with a callback or a promise). */
  watchPool(pool: object, timeoutMs: number, errorOf: () => Error): void;
}

/** What it uses of a pool of node-oracledb. */
interface OraclePool {
  getConnection(...args: unknown[]): unknown;
}

class OrmOracleStallImpl implements OrmOracleStall {
  private readonly _watched = new WeakSet();

  watch(connection: object, timeoutMs: number, errorOf: () => Error): void {
    if (this._watched.has(connection)) {
      return;
    }
    this._watched.add(connection);
    const oracle = connection as OracleConnection;
    oracle.callTimeout = timeoutMs;
    if (timeoutMs <= 0) {
      return;
    }
    const watch = new OrmCallWatch(timeoutMs + BREAK_GRACE_MS, () => {
      this._drop(oracle, errorOf);
    });
    for (const name of CALLS) {
      const call = oracle[name].bind(oracle);
      oracle[name] = (...args) => {
        const running = call(...args);
        // With a callback node-oracledb answers no promise; the ORMs use promises.
        return running instanceof Promise ? this._within(running, watch, errorOf) : running;
      };
    }
  }

  watchPool(pool: object, timeoutMs: number, errorOf: () => Error): void {
    if (this._watched.has(pool)) {
      return;
    }
    this._watched.add(pool);
    const oracle = pool as OraclePool;
    const getConnection = oracle.getConnection.bind(oracle);
    const watched = <C>(connection: C): C => {
      if (typeof connection === 'object' && connection !== null) {
        this.watch(connection, timeoutMs, errorOf);
      }
      return connection;
    };
    oracle.getConnection = (...args) => {
      const callback = args.at(-1);
      if (typeof callback === 'function') {
        const own = callback as (e: unknown, connection?: unknown) => unknown;
        return getConnection(...args.slice(0, -1), (e: unknown, connection?: unknown) =>
          own(e, watched(connection)),
        );
      }
      return (getConnection(...args) as Promise<unknown>).then(watched);
    };
  }

  private _within(
    running: Promise<unknown>,
    watch: OrmCallWatch,
    errorOf: () => Error,
  ): Promise<unknown> {
    let done: (() => boolean) | undefined;
    const stalled = new Promise<never>((_resolve, reject) => {
      done = watch.add(() => {
        reject(errorOf());
      });
    });
    return Promise.race([running, stalled]).finally(() => done?.());
  }

  /** Closes a stalled connection without waiting; from now on it refuses, and closing it is done. */
  private _drop(oracle: OracleConnection, errorOf: () => Error): void {
    const closing = oracle.close({ drop: true });
    if (closing instanceof Promise) {
      closing.catch((e: unknown) => {
        log.warn('A stalled Oracle connection could not be dropped', e);
      });
    }
    for (const name of CALLS) {
      oracle[name] = () => Promise.reject(errorOf());
    }
    oracle.isHealthy = () => false;
    oracle.close = (...args) => {
      const callback = args.at(-1);
      if (typeof callback === 'function') {
        (callback as (e: null) => void)(null);
        return undefined;
      }
      return Promise.resolve();
    };
  }
}

/** The guard of the adapters against an Oracle call that does not end at its `callTimeout`. */
export const ormOracleStall: OrmOracleStall = new OrmOracleStallImpl();
