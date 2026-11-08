import { Injectable, OnBootstrap, OnShutdown, packageGuard } from '@leyyo/core';
import { ormPrismaMetrics } from './metrics.ts';
import { prismas } from './prisma.ts';

// Names of the health checks registered so far; a check is registered once per process.
const checked = new Set<string>();

/**
 * Makes the connection of every Prisma instance at bootstrap and closes them at shutdown. When
 * the application has imported `@leyyo/app-infra`, every instance that owns its connection gets a
 * non-critical health check, `orm-prisma-<name>`; a shared connection has the check of its SQL
 * driver already, and `ormPrismaMetrics` measures the operations of the clients. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class OrmPrismaHost {
  /**
   * Opens or shares the connection of every attached instance; one that fails stops the start.
   * @throws {DeveloperError} `leyyo.orm.not-attached`, `leyyo.orm.prisma.missing-driver`,
   * `leyyo.orm.ambiguous-share`, and the errors of the driver's config and connect.
   */
  @OnBootstrap()
  async resolve(): Promise<void> {
    await prismas.$leyyo.verify();
    await this._attachInfra();
  }

  /** Disconnects every client and closes the connections the instances own. */
  @OnShutdown()
  async close(): Promise<void> {
    await prismas.$leyyo.close();
  }

  /**
   * The metrics and a check per owned connection, when the application has imported
   * `@leyyo/app-infra`.
   */
  private async _attachInfra(): Promise<void> {
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    const infra = await import('@leyyo/app-infra');
    ormPrismaMetrics.attach(infra.metrics);
    for (const item of prismas.list()) {
      const name = `orm-prisma-${item.name}`;
      if (item.isOwned && !checked.has(name)) {
        infra.health.register({ name, critical: false, check: () => item.database.ping() });
        checked.add(name);
      }
    }
  }
}
