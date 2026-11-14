import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { ormHost } from '@leyyo/orm';
import { drizzles } from './drizzle.ts';

/**
 * Opens or shares the connection of every Drizzle instance at bootstrap and closes the owned ones at shutdown. When the application
 * has imported `@leyyo/app-infra`, every instance that owns its connection gets a non-critical
 * health check, `orm-drizzle-<name>`; a shared connection has the check of its SQL driver
 * already. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class OrmDrizzleHost {
  /**
   * Opens or shares the connection of every attached instance; one that fails stops the start.
   * @throws {DeveloperError} `leyyo.orm.drizzle.missing-driver`,
   * `leyyo.orm.ambiguous-share`, and the errors of the driver's config and of its connect.
   */
  @OnBootstrap()
  async resolve(): Promise<void> {
    await ormHost.open(
      drizzles,
      () => import('@leyyo/app-infra'),
      () => ({
        tech: 'drizzle',
        checks: drizzles
          .list()
          .map((item) => [item.name, item.isOwned ? () => item.database.ping() : undefined]),
      }),
    );
  }

  /** Closes every instance. */
  @OnShutdown()
  async close(): Promise<void> {
    await ormHost.close(drizzles);
  }
}
