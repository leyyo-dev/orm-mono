import { isDeepStrictEqual } from 'node:util';
import { connections, DeveloperError, logger } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('OrmShare'));

/** A connection of a leyyo data source as far as sharing needs it (`dsr.5.5`). */
export interface OrmShareable {
  readonly name: string;
  /**
   * The view of the connection for the packages of leyyo: its resolved options and what
   * `.native(...)` gave its driver.
   */
  readonly $leyyo: { options(): unknown; readonly library: unknown };
}

/** What a share is about, for its log line and its errors. */
export interface OrmShareContext {
  /** The kind of the adapter, e.g. `prisma`. */
  readonly kind: string;
  /** The name of the adapter's instance. */
  readonly name: string;
}

/** Finds the attached connection an adapter's instance shares instead of opening its own. */
export interface OrmShare {
  /**
   * The attached connection of the same driver with the parameters of `own` (a connection the
   * adapter built and has not opened), or `undefined`; connections with options of the library
   * (`.native(...)`) are never shared. When a connection opens (`eager`) is no parameter of it,
   * and an option left out equals one that is `undefined`. Logs which connection is shared, and
   * warns of one to the same database and user that is not, because another option differs: the
   * instance opens a pool of its own then, outside the transactions of that connection.
   * @throws {DeveloperError} `leyyo.orm.ambiguous-share` when several connections match.
   */
  find<T extends OrmShareable>(
    own: T,
    attached: readonly T[],
    context: OrmShareContext,
  ): T | undefined;
  /**
   * Opens the connection an instance shares, which may still wait for its first use. An optional
   * one that is down is logged and never fails the instance: `connections` of `@leyyo/core` tries
   * it again. `area` is the area of the connection (`sql`).
   * @throws {ServiceUnavailableError} and the other errors of the open of a required connection.
   */
  open(
    shared: { readonly name: string; connect(): Promise<void> },
    area: string,
    context: OrmShareContext,
  ): Promise<void>;
}

/** The options that say which database a connection goes to, and as whom. */
const ADDRESS: readonly string[] = ['host', 'port', 'database', 'user', 'file', 'url', 'uri'];

class OrmShareImpl implements OrmShare {
  find<T extends OrmShareable>(
    own: T,
    attached: readonly T[],
    context: OrmShareContext,
  ): T | undefined {
    const wanted = this._paramsOf(own);
    const matches: T[] = [];
    for (const item of attached) {
      if (item.constructor !== own.constructor) {
        continue;
      }
      const differs = this._differs(wanted, this._paramsOf(item));
      if (item.$leyyo.library !== undefined) {
        differs.push('.native(...)');
      }
      if (differs.length === 0) {
        matches.push(item);
      } else if (!differs.some((n) => ADDRESS.includes(n))) {
        log.warn(
          'An instance opens a pool of its own to the database of an attached connection, outside its transactions',
          {
            ...context,
            connection: item.name,
            differs,
            hint: 'A connection is shared only when all its options but eager are the same and it has no .native(...); what the instance writes inside a transaction of that connection (@Transactional) is not rolled back with it.',
            fix: 'Give both the same options (the names in differs), or keep them apart on purpose.',
          },
        );
      }
    }
    if (matches.length > 1) {
      throw new DeveloperError(
        'leyyo.orm.ambiguous-share',
        `Several connections have the parameters of the ${context.kind} instance "${context.name}": ${matches.map((i) => i.name).join(', ')}`,
        {
          ...context,
          connections: matches.map((i) => i.name),
          hint: 'An instance shares the one attached connection with its driver and parameters; with several it cannot tell which one is meant.',
          fix: 'Attach one connection with these parameters (one name is enough for all users), or give the instance options that differ from them.',
        },
      );
    }
    const [shared] = matches;
    if (shared !== undefined) {
      log.info('An instance shares a connection', {
        ...context,
        connection: shared.name,
      });
    }
    return shared;
  }

  async open(
    shared: { readonly name: string; connect(): Promise<void> },
    area: string,
    context: OrmShareContext,
  ): Promise<void> {
    // Through `connections` when the host of the area registered it, so it is opened once.
    const connection = connections.find(area, shared.name);
    if (connection === undefined) {
      await shared.connect();
      return;
    }
    try {
      await connection.ensureOpen();
    } catch (e) {
      if (connection.isRequired || e instanceof DeveloperError) {
        throw e;
      }
      log.warn('An instance waits for the optional connection it shares', e, {
        ...context,
        connection: shared.name,
      });
    }
  }

  /** The options of a connection that say what it is: all that are set but `eager`. */
  private _paramsOf(item: OrmShareable): Record<string, unknown> {
    const options = item.$leyyo.options() as Readonly<Record<string, unknown>>;
    return Object.fromEntries(
      Object.entries(options).filter(([name, value]) => name !== 'eager' && value !== undefined),
    );
  }

  /** The names of the options that are not the same, never their values (a password). */
  private _differs(
    a: Readonly<Record<string, unknown>>,
    b: Readonly<Record<string, unknown>>,
  ): string[] {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      (name) => !isDeepStrictEqual(a[name], b[name]),
    );
  }
}

/** Finds the attached connection an adapter's instance shares: `ormShare.find(own, sqls.list(), ...)`. */
export const ormShare: OrmShare = new OrmShareImpl();
