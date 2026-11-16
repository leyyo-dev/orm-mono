import { ormInfra, type OrmInfraTarget } from './infra.ts';
import type { OrmItem, OrmPool } from './pool.ts';

/**
 * What the hosts of the adapters do at bootstrap and shutdown; each host is a class of its own
 * (it joins the application), its methods call these.
 * @internal
 */
export interface OrmHostTool {
  /**
   * Attaches the setups left without `.attach()` and opens every instance of the pool; one that
   * fails stops the start. Then registers the target's health checks with `healthChecks` of
   * `@leyyo/core`; they run once the application plugs a health package into the core.
   * @throws {DeveloperError} the errors of the instances' `attach()` and `resolve()`.
   */
  open<T extends OrmItem>(pool: OrmPool<T>, target: () => OrmInfraTarget): Promise<void>;
  /** Closes every instance of the pool; one that fails does not keep the others open. */
  close<T extends OrmItem>(pool: OrmPool<T>): Promise<void>;
}

class OrmHostToolImpl implements OrmHostTool {
  async open<T extends OrmItem>(pool: OrmPool<T>, target: () => OrmInfraTarget): Promise<void> {
    await pool.$leyyo.verify();
    ormInfra.attach(target());
  }

  async close<T extends OrmItem>(pool: OrmPool<T>): Promise<void> {
    await pool.$leyyo.close();
  }
}

/**
 * The bootstrap and shutdown of the adapters' hosts; only the hosts of leyyo/orm-mono call it.
 * @internal
 */
export const ormHost: OrmHostTool = new OrmHostToolImpl();
