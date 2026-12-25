import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { ORM_SEARCH_HOST, ormHost } from '@leyyo/orm';
import { mongooses } from './mongoose.ts';

/** How long the connections may take to open at bootstrap: a minute. */
const OPEN_TIMEOUT_MS = 60_000;

/**
 * Makes the store of every Mongoose instance at bootstrap and closes the ones they own at
 * shutdown. Through `healthChecks` of `@leyyo/core`, every instance that owns its
 * store gets a non-critical health check, `orm-mongoose-<name>`; a shared store has the check of
 * its driver already, and `ormMongooseMetrics` measures the operations. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class OrmMongooseHost {
  /**
   * Opens or shares the store of every attached instance; one that fails stops the start.
   * Runs after `SearchHost` (`ORM_SEARCH_HOST`), so the indexes of `.search(...)` find its
   * engines attached.
   * @throws {DeveloperError} `leyyo.orm.mongoose.missing-driver`,
   * `leyyo.orm.ambiguous-share`, and the errors of the store's config and connect.
   */
  // Its own time limit, above CONNECTIONS_OPEN_TIMEOUT_MS (30 s): with the lifecycle's 10 s the start
  // would end first, with an error that does not name the connection.
  @OnBootstrap({ after: [ORM_SEARCH_HOST], timeoutMs: OPEN_TIMEOUT_MS })
  async resolve(): Promise<void> {
    await ormHost.open(mongooses, () => ({
      tech: 'mongoose',
      checks: mongooses
        .list()
        .map((item) => [item.name, item.isOwned ? () => item.store.ping() : undefined]),
    }));
  }

  /** Closes the stores the instances own, before `SearchHost` closes the engines (`ORM_SEARCH_HOST`). */
  @OnShutdown({ before: [ORM_SEARCH_HOST] })
  async close(): Promise<void> {
    await ormHost.close(mongooses);
  }
}
