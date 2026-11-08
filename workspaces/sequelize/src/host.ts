import { Injectable, OnBootstrap, OnShutdown, packageGuard } from '@leyyo/core';
import { ormSequelizeMetrics } from './metrics.ts';
import { sequelizes } from './sequelize.ts';

// Names of the health checks registered so far; a check is registered once per process.
const checked = new Set<string>();

/**
 * Opens the connection of every Sequelize instance at bootstrap and closes them at shutdown. When
 * the application has imported `@leyyo/app-infra`, every instance gets a non-critical health
 * check, `orm-sequelize-<name>` (Sequelize's pool is its own), and `ormSequelizeMetrics` measures
 * the queries. Joins the application when the package
 * is imported; never call it yourself.
 */
@Injectable()
export class OrmSequelizeHost {
  /**
   * Opens every attached instance; one that fails stops the start.
   * @throws {DeveloperError} `leyyo.orm.not-attached`, `leyyo.orm.sequelize.missing-driver`, and
   * the errors of the driver's config and of Sequelize's connect.
   */
  @OnBootstrap()
  async resolve(): Promise<void> {
    await sequelizes.$leyyo.verify();
    await this._attachInfra();
  }

  /** Closes every connection. */
  @OnShutdown()
  async close(): Promise<void> {
    await sequelizes.$leyyo.close();
  }

  /** A check per instance, when the application has imported `@leyyo/app-infra`. */
  private async _attachInfra(): Promise<void> {
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    const infra = await import('@leyyo/app-infra');
    ormSequelizeMetrics.attach(infra.metrics);
    for (const item of sequelizes.list()) {
      const name = `orm-sequelize-${item.name}`;
      if (!checked.has(name)) {
        infra.health.register({ name, critical: false, check: () => item.ping() });
        checked.add(name);
      }
    }
  }
}
