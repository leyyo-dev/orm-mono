import { errorMonitor } from 'node:events';

/** What the tool needs of a SQL connection of leyyo: `activeNative` of `@leyyo/sql` (2.0.49). */
export interface OrmJoinDatabase {
  /** The library client that holds the open transaction of the running call, else `undefined`. */
  activeNative(): unknown;
  /**
   * The deadlock that ended the open transaction on a callback connection of mysql2: MySQL rolls all
   * of it back, so a later statement would be committed on its own. Only newer versions of
   * `@leyyo/sql-mysql` have it, with `noteDeadlock`.
   */
  deadlockOf?(connection: object): Error | undefined;
  /** Tells the open transaction on the connection of an error. */
  noteDeadlock?(connection: object, error: unknown): void;
}

/** The statement methods of a client of mysql2. */
const STATEMENTS: readonly unknown[] = ['query', 'execute'];

/** Which methods of a pool follow the open transaction of the running call. */
export interface OrmJoinRoutes {
  /**
   * The methods that run a statement (`query`, `execute`): inside an open transaction they are
   * called on its client, with the same arguments.
   */
  readonly run: readonly string[];
  /**
   * The methods that take a client out of the pool (`connect`, `getConnection`), by name: inside
   * an open transaction they resolve with what the function makes of its client (by default the
   * client lent with `ormJoin.lent`), instead of a second client outside the transaction.
   */
  readonly take?: Readonly<Record<string, ((client: object) => unknown) | undefined>>;
}

/**
 * How an ORM that runs on the pool of a leyyo SQL connection joins the open transaction of that
 * connection (`@Transactional`, `database.transaction(...)`): its statements run on the
 * transaction's client, so they commit and roll back with it.
 * @internal
 */
export interface OrmJoinTool {
  /**
   * The pool as the ORM takes it: the same object to its library (`instanceof`, events, options),
   * whose statement methods run on the client of the open transaction of the running call, read at
   * every call, and on the pool outside one. The client is only borrowed: nothing here commits,
   * rolls back, releases or keeps it. A MySQL transaction that a deadlock ended runs nothing more:
   * its statements and `take` fail with the deadlock.
   */
  routed<N extends object>(database: OrmJoinDatabase, pool: N, routes: OrmJoinRoutes): N;
  /**
   * The client of an open transaction as code that would release it takes it: the same client,
   * whose `release` (and `end` of its callback connection, which mysql2 takes for one) does nothing, since the transaction gives it back itself.
   */
  lent<N extends object>(client: N): N;
}

class OrmJoinToolImpl implements OrmJoinTool {
  routed<N extends object>(database: OrmJoinDatabase, pool: N, routes: OrmJoinRoutes): N {
    const run = new Set(routes.run);
    const take = routes.take ?? {};
    const lent = (client: object): unknown => this._lent(client, database);
    return new Proxy(pool, {
      get: (target, key) => {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== 'function') {
          return value;
        }
        const method = value as (...args: unknown[]) => unknown;
        if (typeof key === 'string' && run.has(key)) {
          return (...args: unknown[]): unknown => {
            const client = database.activeNative() as Record<string, unknown> | undefined;
            return client === undefined
              ? method.apply(target, args)
              : this._guarded(database, client, () =>
                  (client[key] as (...a: unknown[]) => unknown).apply(client, args),
                );
          };
        }
        if (typeof key === 'string' && Object.hasOwn(take, key)) {
          return (...args: unknown[]): unknown => {
            const client = database.activeNative() as object | undefined;
            return client === undefined
              ? method.apply(target, args)
              : this._guarded(database, client, () => Promise.resolve((take[key] ?? lent)(client)));
          };
        }
        return method.bind(target);
      },
    });
  }

  lent<N extends object>(client: N): N {
    return this._lent(client, undefined);
  }

  /** The client without its `release`; with a database that tells of deadlocks, its calls are guarded. */
  private _lent<N extends object>(client: N, database: OrmJoinDatabase | undefined): N {
    const guard = database?.noteDeadlock === undefined ? undefined : database;
    return new Proxy(client, {
      get: (target, key) => {
        if (key === 'release') {
          return (): void => undefined;
        }
        const value: unknown = Reflect.get(target, key, target);
        if (key === 'connection' && typeof value === 'object' && value !== null) {
          return this._lentCore(value, guard);
        }
        if (typeof value !== 'function') {
          return value;
        }
        const method = (value as (...args: unknown[]) => unknown).bind(target);
        return guard !== undefined && STATEMENTS.includes(key)
          ? (...args: unknown[]): unknown => this._guarded(guard, target, () => method(...args))
          : method;
      },
    });
  }

  /**
   * The callback connection under a promise connection of mysql2, which streams rows. Its `end`
   * would give the connection back to the pool, with the transaction still open.
   */
  private _lentCore(core: object, database: OrmJoinDatabase | undefined): object {
    return new Proxy(core, {
      get: (target, key) => {
        if (key === 'end' || key === 'release') {
          return (): void => undefined;
        }
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== 'function') {
          return value;
        }
        const method = (value as (...args: unknown[]) => unknown).bind(target);
        return database !== undefined && STATEMENTS.includes(key)
          ? (...args: unknown[]): unknown => {
              const deadlock = database.deadlockOf?.(core);
              if (deadlock !== undefined) {
                throw deadlock;
              }
              const command = method(...args) as NodeJS.EventEmitter;
              // Only listens in: the error stays with the reader of the stream.
              command.once(errorMonitor, (e: unknown) => database.noteDeadlock?.(core, e));
              return command;
            }
          : method;
      },
    });
  }

  /** Runs a call on the client of the open transaction, unless a deadlock ended that. */
  private _guarded(database: OrmJoinDatabase, client: object, call: () => unknown): unknown {
    if (database.noteDeadlock === undefined) {
      return call();
    }
    const core = this._coreOf(client);
    const deadlock = database.deadlockOf?.(core);
    if (deadlock !== undefined) {
      return Promise.reject(deadlock);
    }
    return Promise.resolve(call()).catch((e: unknown) => {
      database.noteDeadlock?.(core, e);
      throw e;
    });
  }

  /** The callback connection of mysql2, by which the driver knows the transaction. */
  private _coreOf(client: object): object {
    return (client as { connection?: object }).connection ?? client;
  }
}

/** The transaction joining of the SQL adapters. */
export const ormJoin: OrmJoinTool = new OrmJoinToolImpl();
