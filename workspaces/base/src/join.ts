/** What the tool needs of a SQL connection of leyyo: `activeNative` of `@leyyo/sql` (2.0.49). */
export interface OrmJoinDatabase {
  /** The library client that holds the open transaction of the running call, else `undefined`. */
  activeNative(): unknown;
}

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
   * rolls back, releases or keeps it.
   */
  routed<N extends object>(database: OrmJoinDatabase, pool: N, routes: OrmJoinRoutes): N;
  /**
   * The client of an open transaction as code that would release it takes it: the same client,
   * whose `release` does nothing, since the transaction gives it back itself.
   */
  lent<N extends object>(client: N): N;
}

class OrmJoinToolImpl implements OrmJoinTool {
  routed<N extends object>(database: OrmJoinDatabase, pool: N, routes: OrmJoinRoutes): N {
    const run = new Set(routes.run);
    const take = routes.take ?? {};
    const lent = (client: object): unknown => this.lent(client);
    return new Proxy(pool, {
      get(target, key) {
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
              : (client[key] as (...a: unknown[]) => unknown).apply(client, args);
          };
        }
        if (typeof key === 'string' && Object.hasOwn(take, key)) {
          return (...args: unknown[]): unknown => {
            const client = database.activeNative() as object | undefined;
            return client === undefined
              ? method.apply(target, args)
              : Promise.resolve((take[key] ?? lent)(client));
          };
        }
        return method.bind(target);
      },
    });
  }

  lent<N extends object>(client: N): N {
    return new Proxy(client, {
      get(target, key) {
        if (key === 'release') {
          return (): void => undefined;
        }
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  }
}

/** The transaction joining of the SQL adapters. */
export const ormJoin: OrmJoinTool = new OrmJoinToolImpl();
