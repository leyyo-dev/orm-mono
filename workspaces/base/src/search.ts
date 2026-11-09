import { DeveloperError } from '@leyyo/core';
import type { SearchBase } from '@leyyo/search';

/** An engine of `@leyyo/search` as a setup takes it: its name in `searches`, or the engine. */
export type OrmSearchRef = string | SearchBase;

/** Finds the search engine an adapter's `.search(...)` names (`prv.6.3`). */
export interface OrmSearchEngines {
  /**
   * The engine of a reference: an engine is used as it is, a name is read from `searches` of
   * `@leyyo/search`. Called at bootstrap, so the order of setup does not matter.
   * @throws {DeveloperError} `leyyo.orm.missing-search` when `@leyyo/search` is not installed,
   * `leyyo.search.not-found` for an unknown name.
   */
  resolve(ref: OrmSearchRef): Promise<SearchBase>;
}

class OrmSearchEnginesImpl implements OrmSearchEngines {
  async resolve(ref: OrmSearchRef): Promise<SearchBase> {
    if (typeof ref !== 'string') {
      return ref;
    }
    let pool;
    try {
      pool = (await import('@leyyo/search')).searches;
    } catch (e) {
      throw new DeveloperError(
        'leyyo.orm.missing-search',
        `The search engine "${ref}" needs @leyyo/search; install it`,
        {
          engine: ref,
          reason: e instanceof Error ? e.message : String(e),
          hint: '.search(...) with an engine name reads it from searches of @leyyo/search, an optional peer that must be installed for it.',
          fix: 'Install @leyyo/search and one of its drivers (npm install @leyyo/search), attach the engine under this name, or drop .search(...) from the setup.',
        },
      );
    }
    return pool.get(ref);
  }
}

/** Finds the search engine of a reference: `await ormSearchEngines.resolve('main')`. */
export const ormSearchEngines: OrmSearchEngines = new OrmSearchEnginesImpl();
