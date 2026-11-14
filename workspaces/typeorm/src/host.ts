import { Injectable, OnBootstrap, OnShutdown, packageGuard } from '@leyyo/core';
import { ormInfra } from '@leyyo/orm';
import { ormTypeormMetrics } from './metrics.ts';
import { typeorms } from './typeorm.ts';

/**
 * Opens the data source of every TypeORM instance at bootstrap and closes them at shutdown. When
 * the application has imported `@leyyo/app-infra`, every instance gets a non-critical health
 * check, `orm-typeorm-<name>` (TypeORM's pool is its own), and `ormTypeormMetrics` measures the
 * queries. Joins the application when the package
 * is imported; never call it yourself.
 */
@Injectable()
export class OrmTypeormHost {
  /**
   * Opens every attached instance; one that fails stops the start.
   * @throws {DeveloperError} `leyyo.orm.typeorm.missing-driver`, and
   * the errors of the driver's config and of TypeORM's connect.
   */
  @OnBootstrap()
  async resolve(): Promise<void> {
    await typeorms.$leyyo.verify();
    await this._attachInfra();
  }

  /** Closes every data source. */
  @OnShutdown()
  async close(): Promise<void> {
    await typeorms.$leyyo.close();
  }

  /** A check per instance, when the application has imported `@leyyo/app-infra`. */
  private async _attachInfra(): Promise<void> {
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    ormInfra.attach(await import('@leyyo/app-infra'), {
      tech: 'typeorm',
      metrics: ormTypeormMetrics,
      checks: typeorms.list().map((item) => [item.name, () => item.ping()]),
    });
  }
}
