import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { ORM_SEARCH_HOST, ormHost } from '@leyyo/orm';
import { sequelizes } from './sequelize.ts';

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
  @OnBootstrap({ after: [ORM_SEARCH_HOST] })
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
