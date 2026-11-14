import { OrmMetricsImpl, type OrmMetrics, type OrmResult } from '@leyyo/orm';

/**
 * The Prometheus metrics of the Sequelize instances. Nothing is measured until the host attaches
 * them, which it does only when the application has imported `@leyyo/app-infra`.
 */
export interface OrmSequelizeMetrics extends OrmMetrics {
  /**
   * Counts a query by how it ended and observes how long it took: `statement` is its first
   * keyword (`select`, `insert`, `update`, `delete`, ...), never the query.
   */
  executed(connection: string, statement: string, result: OrmResult, seconds: number): void;
}

class OrmSequelizeMetricsImpl extends OrmMetricsImpl implements OrmSequelizeMetrics {
  constructor() {
    super({
      total: {
        name: 'sequelize_queries_total',
        help: 'Queries of a Sequelize instance, by statement and how they ended',
      },
      duration: {
        name: 'sequelize_query_duration_seconds',
        help: 'How long a query of a Sequelize instance took',
      },
      labelNames: ['connection', 'statement'],
      resetKey: 'leyyo.orm-sequelize.metrics',
    });
  }

  executed(connection: string, statement: string, result: OrmResult, seconds: number): void {
    this.record({ connection, statement }, result, seconds);
  }
}

/** The metrics of the Sequelize instances of the process. */
export const ormSequelizeMetrics: OrmSequelizeMetrics = new OrmSequelizeMetricsImpl();
