import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { ormHost } from '@leyyo/orm';
import { ormMikroormMetrics } from './metrics.ts';
import { mikroorms } from './mikroorm.ts';

/**
 * Starts every MikroORM instance at bootstrap and closes them at shutdown. When the application
 * has imported `@leyyo/app-infra`, every instance that owns its connection gets a non-critical
 * health check, `orm-mikroorm-<name>`; a shared connection has the check of its SQL driver
 * already, and `ormMikroormMetrics` measures the queries. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class OrmMikroormHost {
  /**
   * Starts every attached instance; one that fails stops the start.
   * @throws {DeveloperError} `leyyo.orm.mikroorm.missing-driver`,
   * `leyyo.orm.ambiguous-share`, and the errors of the driver's config and of MikroORM's start.
   */
  @OnBootstrap()
  async resolve(): Promise<void> {
    await ormHost.open(
      mikroorms,
      () => import('@leyyo/app-infra'),
      () => ({
        tech: 'mikroorm',
        metrics: ormMikroormMetrics,
        checks: mikroorms
          .list()
          .map((item) => [item.name, item.isOwned ? () => item.ping() : undefined]),
      }),
    );
  }

  /** Closes every instance. */
  @OnShutdown()
  async close(): Promise<void> {
    await ormHost.close(mikroorms);
  }
}
