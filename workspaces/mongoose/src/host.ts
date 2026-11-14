import { Injectable, OnBootstrap, OnShutdown, packageGuard } from '@leyyo/core';
import { ormInfra } from '@leyyo/orm';
import { ormMongooseMetrics } from './metrics.ts';
import { mongooses } from './mongoose.ts';

/**
 * Makes the store of every Mongoose instance at bootstrap and closes the ones they own at
 * shutdown. When the application has imported `@leyyo/app-infra`, every instance that owns its
 * store gets a non-critical health check, `orm-mongoose-<name>`; a shared store has the check of
 * its driver already, and `ormMongooseMetrics` measures the operations. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class OrmMongooseHost {
  /**
   * Opens or shares the store of every attached instance; one that fails stops the start.
   * @throws {DeveloperError} `leyyo.orm.mongoose.missing-driver`,
   * `leyyo.orm.ambiguous-share`, and the errors of the store's config and connect.
   */
  @OnBootstrap()
  async resolve(): Promise<void> {
    await mongooses.$leyyo.verify();
    await this._attachInfra();
  }

  /** Closes the stores the instances own. */
  @OnShutdown()
  async close(): Promise<void> {
    await mongooses.$leyyo.close();
  }

  /** A check per owned store, when the application has imported `@leyyo/app-infra`. */
  private async _attachInfra(): Promise<void> {
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    ormInfra.attach(await import('@leyyo/app-infra'), {
      tech: 'mongoose',
      metrics: ormMongooseMetrics,
      checks: mongooses
        .list()
        .map((item) => [item.name, item.isOwned ? () => item.store.ping() : undefined]),
    });
  }
}
