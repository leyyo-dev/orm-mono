import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { ormHost } from '@leyyo/orm';
import { mongooses } from './mongoose.ts';

/**
 * Makes the store of every Mongoose instance at bootstrap and closes the ones they own at
 * shutdown. Through `healthChecks` of `@leyyo/core`, every instance that owns its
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
    await ormHost.open(mongooses, () => ({
      tech: 'mongoose',
      checks: mongooses
        .list()
        .map((item) => [item.name, item.isOwned ? () => item.store.ping() : undefined]),
    }));
  }

  /** Closes the stores the instances own. */
  @OnShutdown()
  async close(): Promise<void> {
    await ormHost.close(mongooses);
  }
}
