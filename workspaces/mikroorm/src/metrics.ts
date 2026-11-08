import type { OrmMetricCounter, OrmMetricFactory, OrmMetricHistogram } from '@leyyo/orm';
import { testResets } from '@leyyo/core';

/** How an operation ended. */
export type OrmMikroormResult = 'ok' | 'error';

/**
 * The Prometheus metrics of the MikroORM instances. Nothing is measured until the host attaches
 * them, which it does only when the application has imported `@leyyo/app-infra`.
 */
export interface OrmMikroormMetrics {
  /** Creates the metrics once; later calls do nothing. */
  attach(factory: OrmMetricFactory): void;
  /**
   * Counts a query by how it ended and observes how long it took: `statement` is its first
   * keyword (`select`, `insert`, `update`, `delete`, ...), never the query.
   */
  executed(connection: string, statement: string, result: OrmMikroormResult, seconds: number): void;
  /** Only for tests: forgets the metrics, so another factory can be attached. */
  $testReset(): void;
}

class OrmMikroormMetricsImpl implements OrmMikroormMetrics {
  private _operations: OrmMetricCounter | undefined;
  private _duration: OrmMetricHistogram | undefined;

  attach(factory: OrmMetricFactory): void {
    if (this._operations !== undefined) {
      return;
    }
    this._operations = factory.createCounter({
      name: 'mikroorm_queries_total',
      help: 'Queries of a MikroORM instance, by statement and how they ended',
      labelNames: ['connection', 'statement', 'result'],
    });
    this._duration = factory.createHistogram({
      name: 'mikroorm_query_duration_seconds',
      help: 'How long a query of a MikroORM instance took',
      labelNames: ['connection', 'statement'],
    });
  }

  executed(
    connection: string,
    statement: string,
    result: OrmMikroormResult,
    seconds: number,
  ): void {
    this._operations?.inc({ connection, statement, result });
    this._duration?.observe({ connection, statement }, seconds);
  }

  $testReset(): void {
    this._operations = undefined;
    this._duration = undefined;
  }
}

/** The metrics of the MikroORM instances of the process. */
export const ormMikroormMetrics: OrmMikroormMetrics = new OrmMikroormMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.orm-prisma.metrics', () => {
  ormMikroormMetrics.$testReset();
});
