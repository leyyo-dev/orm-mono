import { OrmMetricsImpl, type OrmMetrics, type OrmResult } from '@leyyo/orm';

/**
 * The Prometheus metrics of the MikroORM instances. They are created through `metricFactory` of
 * `@leyyo/core` at their first use; nothing is measured until the application plugs a metrics
 * package into the core.
 */
export interface OrmMikroormMetrics extends OrmMetrics {
  /**
   * Counts a query by how it ended and observes how long it took: `statement` is its first
   * keyword (`select`, `insert`, `update`, `delete`, ...), never the query.
   */
  executed(connection: string, statement: string, result: OrmResult, seconds: number): void;
}

class OrmMikroormMetricsImpl extends OrmMetricsImpl implements OrmMikroormMetrics {
  constructor() {
    super({
      total: {
        name: 'mikroorm_queries_total',
        help: 'Queries of a MikroORM instance, by statement and how they ended',
      },
      duration: {
        name: 'mikroorm_query_duration_seconds',
        help: 'How long a query of a MikroORM instance took',
      },
      labelNames: ['connection', 'statement'],
      resetKey: 'leyyo.orm-mikroorm.metrics',
    });
  }

  executed(connection: string, statement: string, result: OrmResult, seconds: number): void {
    this.record({ connection, statement }, result, seconds);
  }
}

/** The metrics of the MikroORM instances of the process. */
export const ormMikroormMetrics: OrmMikroormMetrics = new OrmMikroormMetricsImpl();
