import {
  DeveloperError,
  lazyRef,
  lifecycleExtensions,
  packageGuard,
  token,
  type AnyClass,
  type InjectionKey,
  type LazyRef,
} from '@leyyo/core';
import type { SearchBase } from '@leyyo/search';
import { FQN } from './leyyo/namespace.ts';

/** An engine of `@leyyo/search` as a setup takes it: its name in `searches`, or the engine. */
export type OrmSearchRef = string | SearchBase;

/** Finds the search engine an adapter's `.search(...)` names (`prv.6.3`). */
export interface OrmSearchEngines {
  /**
   * The engine of a reference: an engine is used as it is, a name is read from `searches` of
   * `@leyyo/search`. Called at bootstrap, after `SearchHost` (`ORM_SEARCH_HOST`), so the order of
   * setup and of the hosts does not matter.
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

/** Stands for `SearchHost` when `@leyyo/search` is not loaded: no class with hooks, so no order. */
const NO_SEARCH_HOST = token<unknown>(FQN.of('NoSearchHost'));

/** `SearchHost` of `@leyyo/search`, once the start found the package loaded. */
let searchHost: AnyClass | undefined;

// At the bootstrap stage, before its hooks are put in order: `SearchHost` is read only when the
// application loaded `@leyyo/search` (its engines need it), so this package never loads it.
lifecycleExtensions.add({
  name: 'leyyo.orm.search-host',
  bootstrap: async () => {
    if (searchHost === undefined && packageGuard.has('@leyyo/search')) {
      searchHost = (await import('@leyyo/search')).SearchHost;
    }
  },
  attach: () => () => undefined,
});

/**
 * `SearchHost` of `@leyyo/search` for the order of the adapters' hosts, without importing the
 * optional peer: `@OnBootstrap({ after: [ORM_SEARCH_HOST] })` makes an adapter's indexes after the
 * search engines are attached and known to `connections` (an engine opens on its first call,
 * `dsr.3.8`), `@OnShutdown({ before: [ORM_SEARCH_HOST] })` closes the adapter before its engines.
 * Without `@leyyo/search` it names a token no class with hooks has, which orders nothing.
 * @internal
 */
export const ORM_SEARCH_HOST: LazyRef<InjectionKey> = lazyRef(
  (): InjectionKey => searchHost ?? NO_SEARCH_HOST,
);
