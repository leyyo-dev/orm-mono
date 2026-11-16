import { healthChecks } from '@leyyo/core';

/** What a host of an adapter hands to `ormInfra.attach(...)`. */
export interface OrmInfraTarget {
  /** The adapter's technology: `typeorm`; the checks are `orm-<tech>-<name>`. */
  readonly tech: string;
  /**
   * A check per instance by its name; `undefined` for an instance whose connection is shared (its
   * driver has the check already).
   */
  readonly checks: readonly (readonly [
    name: string,
    check: (() => Promise<unknown>) | undefined,
  ])[];
}

/**
 * Registers a non-critical health check per instance of the adapters with `healthChecks` of
 * `@leyyo/core`, once per process. Only the hosts of leyyo/orm-mono call it.
 * @internal
 */
export interface OrmInfraTool {
  /** Registers the checks of the target that are not registered yet. */
  attach(target: OrmInfraTarget): void;
}

class OrmInfraToolImpl implements OrmInfraTool {
  attach(target: OrmInfraTarget): void {
    for (const [item, check] of target.checks) {
      const name = `orm-${target.tech}-${item}`;
      if (check !== undefined && !healthChecks.has(name)) {
        healthChecks.register({ name, critical: false, check });
      }
    }
  }
}

/**
 * Registers the health checks of the adapters' instances; only the hosts of leyyo/orm-mono call it.
 * @internal
 */
export const ormInfra: OrmInfraTool = new OrmInfraToolImpl();
