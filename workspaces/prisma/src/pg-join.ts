import { ormJoin } from '@leyyo/orm';
import type { SqlBase } from '@leyyo/sql';

/** `query` of a pg client, as Prisma's adapter calls it: a text or a query config. */
type PgQuery = (...args: unknown[]) => Promise<unknown>;

/** The answer of a statement that was not sent. */
const NOTHING = Object.freeze({ rows: [], fields: [], rowCount: 0, command: '' });

/** The savepoints of Prisma transactions that joined a transaction of a leyyo connection. */
let savepoints = 0;

/** How Prisma on the pg pool of a leyyo connection joins the open transaction of that connection. */
export interface OrmPrismaPgJoin {
  /**
   * The pool of the connection as `PrismaPg` takes it: a statement of Prisma runs on the client
   * that holds the open transaction of the running call (`database.activeNative()`, read at every
   * statement), and on the pool outside one. A transaction Prisma begins inside it (`$transaction`,
   * a nested write) is a savepoint of it: the adapter's `BEGIN`, `COMMIT` and `ROLLBACK` become
   * the savepoint, its release and the way back to it, since a `BEGIN` cannot run inside the open
   * transaction and a `COMMIT` would end it; the isolation level it asks for is not applied.
   */
  pool(database: SqlBase): object;
}

class OrmPrismaPgJoinImpl implements OrmPrismaPgJoin {
  pool(database: SqlBase): object {
    return ormJoin.routed(database, database.native as object, {
      run: ['query'],
      take: { connect: (client) => this._borrowed(client) },
    });
  }

  /**
   * The client of the open transaction as Prisma's adapter takes it for a transaction of its
   * own: its `release` does nothing, and the statements that begin and end a transaction are
   * those of a savepoint.
   */
  private _borrowed(client: object): object {
    const query = (client as { query: PgQuery }).query.bind(client);
    const open: string[] = [];
    const routed: PgQuery = async (...args) => {
      const [first] = args;
      const text =
        typeof first === 'string' ? first : (first as { text?: unknown } | undefined)?.text;
      if (text === 'BEGIN') {
        savepoints += 1;
        const name = `leyyo_prisma_${String(savepoints)}`;
        const result = await query(`SAVEPOINT ${name}`);
        open.push(name);
        return result;
      }
      if (text === 'COMMIT' || text === 'ROLLBACK') {
        const name = open.pop();
        if (name === undefined) {
          return NOTHING;
        }
        if (text === 'ROLLBACK') {
          await query(`ROLLBACK TO SAVEPOINT ${name}`);
        }
        return query(`RELEASE SAVEPOINT ${name}`);
      }
      if (typeof text === 'string' && text.startsWith('SET TRANSACTION ISOLATION LEVEL')) {
        return NOTHING;
      }
      return query(...args);
    };
    return new Proxy(client, {
      get(target, key) {
        if (key === 'release') {
          return (): void => undefined;
        }
        if (key === 'query') {
          return routed;
        }
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  }
}

/** The transaction joining of Prisma on PostgreSQL. */
export const ormPrismaPgJoin: OrmPrismaPgJoin = new OrmPrismaPgJoinImpl();
