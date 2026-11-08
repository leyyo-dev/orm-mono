import { Injectable, OnBootstrap, OnShutdown, packageGuard } from '@leyyo/core';
import { drizzles } from './drizzle.ts';

// Names of the health checks registered so far; a check is registered once per process.
const checked = new Set<string>();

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
   * @throws {DeveloperError} `leyyo.orm.not-attached`, `leyyo.orm.drizzle.missing-driver`,
   * `leyyo.orm.ambiguous-share`, and the errors of the driver's config and of its connect.
   */
  @OnBootstrap()
  async resolve(): Promise<void> {
    await drizzles.$leyyo.verify();
    await this._attachInfra();
  }

  /** Closes every instance. */
  @OnShutdown()
  async close(): Promise<void> {
    await drizzles.$leyyo.close();
  }

  /** A check per owned connection, when the application has imported `@leyyo/app-infra`. */
  private async _attachInfra(): Promise<void> {
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    const infra = await import('@leyyo/app-infra');
    for (const item of drizzles.list()) {
      const name = `orm-drizzle-${item.name}`;
      if (item.isOwned && !checked.has(name)) {
        infra.health.register({ name, critical: false, check: () => item.database.ping() });
        checked.add(name);
      }
    }
  }
}
