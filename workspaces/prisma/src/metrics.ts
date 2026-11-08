import type { OrmMetricCounter, OrmMetricFactory, OrmMetricHistogram } from '@leyyo/orm';
import { testResets } from '@leyyo/core';

/** How an operation ended. */
export type OrmPrismaResult = 'ok' | 'error';

/**
 * The Prometheus metrics of the Prisma instances. Nothing is measured until the host attaches
 * them, which it does only when the application has imported `@leyyo/app-infra`.
 */
export interface OrmPrismaMetrics {
  /** Creates the metrics once; later calls do nothing. */
  attach(factory: OrmMetricFactory): void;
  /**
   * Counts an operation by how it ended and observes how long it took. `model` is the model's
   * name, or `raw` for `$queryRaw`, `$executeRaw` and the like.
   */
  executed(
    connection: string,
    model: string,
    operation: string,
    result: OrmPrismaResult,
    seconds: number,
  ): void;
  /** Only for tests: forgets the metrics, so another factory can be attached. */
  $testReset(): void;
}

class OrmPrismaMetricsImpl implements OrmPrismaMetrics {
  private _operations: OrmMetricCounter | undefined;
  private _duration: OrmMetricHistogram | undefined;

  attach(factory: OrmMetricFactory): void {
    if (this._operations !== undefined) {
      return;
    }
    this._operations = factory.createCounter({
      name: 'prisma_operations_total',
      help: 'Operations of a Prisma client, by model, operation and how they ended',
      labelNames: ['connection', 'model', 'operation', 'result'],
    });
    this._duration = factory.createHistogram({
      name: 'prisma_operation_duration_seconds',
      help: 'How long an operation of a Prisma client took',
      labelNames: ['connection', 'model', 'operation'],
    });
  }

  executed(
    connection: string,
    model: string,
    operation: string,
    result: OrmPrismaResult,
    seconds: number,
  ): void {
    this._operations?.inc({ connection, model, operation, result });
    this._duration?.observe({ connection, model, operation }, seconds);
  }

  $testReset(): void {
    this._operations = undefined;
    this._duration = undefined;
  }
}

/** The metrics of the Prisma instances of the process. */
export const ormPrismaMetrics: OrmPrismaMetrics = new OrmPrismaMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.orm-prisma.metrics', () => {
  ormPrismaMetrics.$testReset();
});
