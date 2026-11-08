import type { OrmMetricCounter, OrmMetricFactory, OrmMetricHistogram } from '@leyyo/orm';
import { testResets } from '@leyyo/core';

/** How an operation ended. */
export type OrmTypeormResult = 'ok' | 'error';

/**
 * The Prometheus metrics of the TypeORM instances. Nothing is measured until the host attaches
 * them, which it does only when the application has imported `@leyyo/app-infra`.
 */
export interface OrmTypeormMetrics {
  /** Creates the metrics once; later calls do nothing. */
  attach(factory: OrmMetricFactory): void;
  /**
   * Counts a query by how it ended and observes how long it took: `statement` is its first
   * keyword (`select`, `insert`, `update`, `delete`, ...), never the query.
   */
  executed(connection: string, statement: string, result: OrmTypeormResult, seconds: number): void;
  /** Only for tests: forgets the metrics, so another factory can be attached. */
  $testReset(): void;
}

class OrmTypeormMetricsImpl implements OrmTypeormMetrics {
  private _operations: OrmMetricCounter | undefined;
  private _duration: OrmMetricHistogram | undefined;

  attach(factory: OrmMetricFactory): void {
    if (this._operations !== undefined) {
      return;
    }
    this._operations = factory.createCounter({
      name: 'typeorm_queries_total',
      help: 'Queries of a TypeORM data source, by statement and how they ended',
      labelNames: ['connection', 'statement', 'result'],
    });
    this._duration = factory.createHistogram({
      name: 'typeorm_query_duration_seconds',
      help: 'How long a query of a TypeORM data source took',
      labelNames: ['connection', 'statement'],
    });
  }

  executed(connection: string, statement: string, result: OrmTypeormResult, seconds: number): void {
    this._operations?.inc({ connection, statement, result });
    this._duration?.observe({ connection, statement }, seconds);
  }

  $testReset(): void {
    this._operations = undefined;
    this._duration = undefined;
  }
}

/** The metrics of the TypeORM instances of the process. */
export const ormTypeormMetrics: OrmTypeormMetrics = new OrmTypeormMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.orm-prisma.metrics', () => {
  ormTypeormMetrics.$testReset();
});
