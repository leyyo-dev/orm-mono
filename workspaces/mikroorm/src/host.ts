import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { ORM_SEARCH_HOST, ormHost } from '@leyyo/orm';
import { mikroorms } from './mikroorm.ts';

/** How long the connections may take to open at bootstrap: a minute. */
const OPEN_TIMEOUT_MS = 60_000;

/**
 * Starts every MikroORM instance at bootstrap and closes them at shutdown. Through `healthChecks` of `@leyyo/core`, every instance that owns its connection gets a non-critical
 * health check, `orm-mikroorm-<name>`; a shared connection has the check of its SQL driver
 * already, and `ormMikroormMetrics` measures the queries. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class OrmMikroormHost {
  /**
   * Starts every attached instance; one that fails stops the start.
   * Runs after `SearchHost` (`ORM_SEARCH_HOST`), so the indexes of `.search(...)` find its
   * engines attached.
   * @throws {DeveloperError} `leyyo.orm.mikroorm.missing-driver`,
   * `leyyo.orm.ambiguous-share`, and the errors of the driver's config and of MikroORM's start.
   */
  // Its own time limit, above CONNECTIONS_OPEN_TIMEOUT_MS (30 s): with the lifecycle's 10 s the start
  // would end first, with an error that does not name the connection.
  @OnBootstrap({ after: [ORM_SEARCH_HOST], timeoutMs: OPEN_TIMEOUT_MS })
  async resolve(): Promise<void> {
    await ormHost.open(mikroorms, () => ({
      tech: 'mikroorm',
      checks: mikroorms
        .list()
        .map((item) => [item.name, item.isOwned ? () => item.ping() : undefined]),
    }));
  }

  /** Closes every instance, before `SearchHost` closes the engines (`ORM_SEARCH_HOST`). */
  @OnShutdown({ before: [ORM_SEARCH_HOST] })
  async close(): Promise<void> {
    await ormHost.close(mikroorms);
  }
}
