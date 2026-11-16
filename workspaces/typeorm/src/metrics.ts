import { OrmMetricsImpl, type OrmMetrics, type OrmResult } from '@leyyo/orm';

/**
 * The Prometheus metrics of the TypeORM instances. They are created through `metricFactory` of
 * `@leyyo/core` at their first use; nothing is measured until the application plugs a metrics
 * package into the core.
 */
export interface OrmTypeormMetrics extends OrmMetrics {
  /**
   * Counts a query by how it ended and observes how long it took: `statement` is its first
   * keyword (`select`, `insert`, `update`, `delete`, ...), never the query.
   */
  executed(connection: string, statement: string, result: OrmResult, seconds: number): void;
}

class OrmTypeormMetricsImpl extends OrmMetricsImpl implements OrmTypeormMetrics {
  constructor() {
    super({
      total: {
        name: 'typeorm_queries_total',
        help: 'Queries of a TypeORM data source, by statement and how they ended',
      },
      duration: {
        name: 'typeorm_query_duration_seconds',
        help: 'How long a query of a TypeORM data source took',
      },
      labelNames: ['connection', 'statement'],
      resetKey: 'leyyo.orm-typeorm.metrics',
    });
  }

  executed(connection: string, statement: string, result: OrmResult, seconds: number): void {
    this.record({ connection, statement }, result, seconds);
  }
}

/** The metrics of the TypeORM instances of the process. */
export const ormTypeormMetrics: OrmTypeormMetrics = new OrmTypeormMetricsImpl();
