import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { ORM_SEARCH_HOST, ormHost } from '@leyyo/orm';
import { sequelizes } from './sequelize.ts';

/** How long the connections may take to open at bootstrap: a minute. */
const OPEN_TIMEOUT_MS = 60_000;

/**
 * Opens the connection of every Sequelize instance at bootstrap and closes them at shutdown. Through `healthChecks` of
 * `@leyyo/core`, every instance gets a non-critical health
 * check, `orm-sequelize-<name>` (Sequelize's pool is its own), and `ormSequelizeMetrics` measures
 * the queries. Joins the application when the package
 * is imported; never call it yourself.
 */
@Injectable()
export class OrmSequelizeHost {
  /**
   * Opens every attached instance; one that fails stops the start.
   * Runs after `SearchHost` (`ORM_SEARCH_HOST`), so the indexes of `.search(...)` find its
   * engines attached.
   * @throws {DeveloperError} `leyyo.orm.sequelize.missing-driver`, and
   * the errors of the driver's config and of Sequelize's connect.
   */
  // Its own time limit, above CONNECTIONS_OPEN_TIMEOUT_MS (30 s): with the lifecycle's 10 s the start
  // would end first, with an error that does not name the connection.
  @OnBootstrap({ after: [ORM_SEARCH_HOST], timeoutMs: OPEN_TIMEOUT_MS })
  async resolve(): Promise<void> {
    await ormHost.open(sequelizes, () => ({
      tech: 'sequelize',
      checks: sequelizes.list().map((item) => [item.name, () => item.ping()]),
    }));
  }

  /** Closes every connection, before `SearchHost` closes the engines (`ORM_SEARCH_HOST`). */
  @OnShutdown({ before: [ORM_SEARCH_HOST] })
  async close(): Promise<void> {
    await ormHost.close(sequelizes);
  }
}
