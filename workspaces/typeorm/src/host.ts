import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { ormHost } from '@leyyo/orm';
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
    await ormHost.open(
      typeorms,
      () => import('@leyyo/app-infra'),
      () => ({
        tech: 'typeorm',
        metrics: ormTypeormMetrics,
        checks: typeorms.list().map((item) => [item.name, () => item.ping()]),
      }),
    );
  }

  /** Closes every data source. */
  @OnShutdown()
  async close(): Promise<void> {
    await ormHost.close(typeorms);
  }
}
