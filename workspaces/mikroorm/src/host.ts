import { Injectable, OnBootstrap, OnShutdown, packageGuard } from '@leyyo/core';
import { ormMikroormMetrics } from './metrics.ts';
import { mikroorms } from './mikroorm.ts';

// Names of the health checks registered so far; a check is registered once per process.
const checked = new Set<string>();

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
   * @throws {DeveloperError} `leyyo.orm.not-attached`, `leyyo.orm.mikroorm.missing-driver`,
   * `leyyo.orm.ambiguous-share`, and the errors of the driver's config and of MikroORM's start.
   */
  @OnBootstrap()
  async resolve(): Promise<void> {
    await mikroorms.$leyyo.verify();
    await this._attachInfra();
  }

  /** Closes every instance. */
  @OnShutdown()
  async close(): Promise<void> {
    await mikroorms.$leyyo.close();
  }

  /** A check per owned connection, when the application has imported `@leyyo/app-infra`. */
  private async _attachInfra(): Promise<void> {
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    const infra = await import('@leyyo/app-infra');
    ormMikroormMetrics.attach(infra.metrics);
    for (const item of mikroorms.list()) {
      const name = `orm-mikroorm-${item.name}`;
      if (item.isOwned && !checked.has(name)) {
        infra.health.register({ name, critical: false, check: () => item.ping() });
        checked.add(name);
      }
    }
  }
}
