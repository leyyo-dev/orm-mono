import type { OrmMetricFactory, OrmMetrics } from './metrics.ts';

/**
 * The part of `@leyyo/app-infra` the hosts of the adapters need; a host imports the package only
 * when the application has imported it, and hands it over, so this package never loads it.
 */
export interface OrmInfra {
  /** `metrics` of `@leyyo/app-infra`. */
  readonly metrics: OrmMetricFactory;
  /** `health` of `@leyyo/app-infra`. */
  readonly health: {
    register(check: {
      readonly name: string;
      readonly critical: boolean;
      readonly check: () => Promise<unknown>;
    }): void;
  };
}

/** What a host of an adapter hands to `ormInfra.attach(...)`. */
export interface OrmInfraTarget {
  /** The adapter's technology: `typeorm`; the checks are `orm-<tech>-<name>`. */
  readonly tech: string;
  /** The adapter's metrics, when it has them. */
  readonly metrics?: OrmMetrics;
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
 * Attaches the adapters' instances to `@leyyo/app-infra`: their metrics and a non-critical health
 * check per instance, registered once per process. Only the hosts of leyyo/orm-mono call it.
 * @internal
 */
export interface OrmInfraTool {
  /** Attaches the target's metrics and registers the checks that are not registered yet. */
  attach(infra: OrmInfra, target: OrmInfraTarget): void;
}

class OrmInfraToolImpl implements OrmInfraTool {
  // Names of the health checks registered so far; a check is registered once per process.
  private readonly _checked = new Set<string>();

  attach(infra: OrmInfra, target: OrmInfraTarget): void {
    target.metrics?.attach(infra.metrics);
    for (const [item, check] of target.checks) {
      const name = `orm-${target.tech}-${item}`;
      if (check !== undefined && !this._checked.has(name)) {
        infra.health.register({ name, critical: false, check });
        this._checked.add(name);
      }
    }
  }
}

/**
 * Attaches the adapters' instances to `@leyyo/app-infra`; only the hosts of leyyo/orm-mono call it.
 * @internal
 */
export const ormInfra: OrmInfraTool = new OrmInfraToolImpl();
