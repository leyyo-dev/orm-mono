import { OrmMetricsImpl, type OrmMetrics, type OrmResult } from '@leyyo/orm';

/**
 * The Prometheus metrics of the Prisma instances. They are created through `metricFactory` of
 * `@leyyo/core` at their first use; nothing is measured until the application plugs a metrics
 * package into the core.
 */
export interface OrmPrismaMetrics extends OrmMetrics {
  /**
   * Counts an operation by how it ended and observes how long it took. `model` is the model's
   * name, or `raw` for `$queryRaw`, `$executeRaw` and the like.
   */
  executed(
    connection: string,
    model: string,
    operation: string,
    result: OrmResult,
    seconds: number,
  ): void;
}

class OrmPrismaMetricsImpl extends OrmMetricsImpl implements OrmPrismaMetrics {
  constructor() {
    super({
      total: {
        name: 'prisma_operations_total',
        help: 'Operations of a Prisma client, by model, operation and how they ended',
      },
      duration: {
        name: 'prisma_operation_duration_seconds',
        help: 'How long an operation of a Prisma client took',
      },
      labelNames: ['connection', 'model', 'operation'],
      resetKey: 'leyyo.orm-prisma.metrics',
    });
  }

  executed(
    connection: string,
    model: string,
    operation: string,
    result: OrmResult,
    seconds: number,
  ): void {
    this.record({ connection, model, operation }, result, seconds);
  }
}

/** The metrics of the Prisma instances of the process. */
export const ormPrismaMetrics: OrmPrismaMetrics = new OrmPrismaMetricsImpl();
