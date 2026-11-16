import { OrmMetricsImpl, type OrmMetrics, type OrmResult } from '@leyyo/orm';

/**
 * The Prometheus metrics of the Mongoose instances. They are created through `metricFactory` of
 * `@leyyo/core` at their first use; nothing is measured until the application plugs a metrics
 * package into the core.
 */
export interface OrmMongooseMetrics extends OrmMetrics {
  /**
   * Counts an operation by how it ended and observes how long it took: `model` is the model's
   * name, `operation` the query, document or aggregate operation (`find`, `save`, ...).
   */
  executed(
    connection: string,
    model: string,
    operation: string,
    result: OrmResult,
    seconds: number,
  ): void;
}

class OrmMongooseMetricsImpl extends OrmMetricsImpl implements OrmMongooseMetrics {
  constructor() {
    super({
      total: {
        name: 'mongoose_operations_total',
        help: 'Operations of a Mongoose connection, by model, operation and how they ended',
      },
      duration: {
        name: 'mongoose_operation_duration_seconds',
        help: 'How long an operation of a Mongoose connection took',
      },
      labelNames: ['connection', 'model', 'operation'],
      resetKey: 'leyyo.orm-mongoose.metrics',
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

/** The metrics of the Mongoose instances of the process. */
export const ormMongooseMetrics: OrmMongooseMetrics = new OrmMongooseMetricsImpl();
