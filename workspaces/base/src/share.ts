import { isDeepStrictEqual } from 'node:util';
import { DeveloperError, logger } from '@leyyo/core';

const log = logger.named('leyyo.orm.OrmShare');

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
   * (`.native(...)`) are never shared. Logs which connection is shared.
   * @throws {DeveloperError} `leyyo.orm.ambiguous-share` when several connections match.
   */
  find<T extends OrmShareable>(
    own: T,
    attached: readonly T[],
    context: OrmShareContext,
  ): T | undefined;
}

class OrmShareImpl implements OrmShare {
  find<T extends OrmShareable>(
    own: T,
    attached: readonly T[],
    context: OrmShareContext,
  ): T | undefined {
    const wanted = own.$leyyo.options();
    const matches = attached.filter(
      (i) =>
        i.constructor === own.constructor &&
        i.$leyyo.library === undefined &&
        isDeepStrictEqual(i.$leyyo.options(), wanted),
    );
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
}

/** Finds the attached connection an adapter's instance shares: `ormShare.find(own, sqls.list(), ...)`. */
export const ormShare: OrmShare = new OrmShareImpl();
