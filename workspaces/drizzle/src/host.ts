import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { ORM_SEARCH_HOST, ormHost } from '@leyyo/orm';
import { drizzles } from './drizzle.ts';

/**
 * Opens or shares the connection of every Drizzle instance at bootstrap and closes the owned ones at shutdown. Through `healthChecks` of `@leyyo/core`, every instance that owns its connection gets a non-critical
 * health check, `orm-drizzle-<name>`; a shared connection has the check of its SQL driver
 * already. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class OrmDrizzleHost {
  /**
   * Opens or shares the connection of every attached instance; one that fails stops the start.
   * Runs after `SearchHost` (`ORM_SEARCH_HOST`), so the indexes of `.search(...)` find its
   * engines attached.
   * @throws {DeveloperError} `leyyo.orm.drizzle.missing-driver`,
   * `leyyo.orm.ambiguous-share`, and the errors of the driver's config and of its connect.
   */
  @OnBootstrap({ after: [ORM_SEARCH_HOST] })
  async resolve(): Promise<void> {
    await ormHost.open(drizzles, () => ({
      tech: 'drizzle',
      checks: drizzles
        .list()
        .map((item) => [item.name, item.isOwned ? () => item.database.ping() : undefined]),
    }));
  }

  /** Closes every instance, before `SearchHost` closes the engines (`ORM_SEARCH_HOST`). */
  @OnShutdown({ before: [ORM_SEARCH_HOST] })
  async close(): Promise<void> {
    await ormHost.close(drizzles);
  }
}
