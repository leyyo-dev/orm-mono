import { metricFactory, testResets, type MetricCounter, type MetricHistogram } from '@leyyo/core';
import type { OrmResult } from './orm-result.ts';

/** The two metrics of an adapter and their labels besides `result`. */
export interface OrmMetricNames {
  /** The counter of operations by how they ended: `typeorm_queries_total`. */
  readonly total: { readonly name: string; readonly help: string };
  /** The histogram of how long they took: `typeorm_query_duration_seconds`. */
  readonly duration: { readonly name: string; readonly help: string };
  /** The labels of both, without `result`: `['connection', 'statement']`. */
  readonly labelNames: readonly string[];
  /** The key of its reset in `testResets` of `@leyyo/core`: `leyyo.orm-typeorm.metrics`. */
  readonly resetKey: string;
}

/**
 * The Prometheus metrics of an adapter's instances, created through `metricFactory` of
 * `@leyyo/core` at their first use. Nothing is measured until the application plugs a metrics
 * package into the core.
 */
export interface OrmMetrics {
  /** Only for tests: forgets the metrics, so they are created again at their next use. */
  $testReset(): void;
}

/** The first keywords of the SQL queries measured by name; any other is `other`. */
const STATEMENTS: readonly string[] = [
  'select',
  'insert',
  'update',
  'delete',
  'with',
  'create',
  'alter',
  'drop',
  'start',
  'begin',
  'commit',
  'rollback',
];

/**
 * The metrics every adapter keeps: a counter of its operations by how they ended and a histogram
 * of how long they took. An adapter extends it and adds `executed(...)` with its own labels.
 */
export class OrmMetricsImpl implements OrmMetrics {
  private readonly _names: OrmMetricNames;
  private _operations: MetricCounter | undefined;
  private _duration: MetricHistogram | undefined;

  /** Takes the names of the metrics and registers the reset under `names.resetKey`. */
  constructor(names: OrmMetricNames) {
    this._names = names;
    // Back to the start in a test: testResets.$testRun() of @leyyo/core.
    testResets.register(names.resetKey, () => {
      this.$testReset();
    });
  }

  /**
   * The statement label of a SQL query: its first keyword in lowercase (`select`, `insert`, ...,
   * `start` and `begin` of a transaction), `other` for any other; never the query.
   */
  static statementOf(sql: string): string {
    const keyword = /^\s*(\w+)/.exec(sql)?.[1]?.toLowerCase() ?? '';
    return STATEMENTS.includes(keyword) ? keyword : 'other';
  }

  /**
   * Counts an operation by how it ended and observes how long it took; creates the metrics at the
   * first call.
   */
  record(labels: Readonly<Record<string, string>>, result: OrmResult, seconds: number): void {
    const { total, duration, labelNames } = this._names;
    this._operations ??= metricFactory.createCounter({
      ...total,
      labelNames: [...labelNames, 'result'],
    });
    this._duration ??= metricFactory.createHistogram({ ...duration, labelNames });
    this._operations.inc({ ...labels, result });
    this._duration.observe(labels, seconds);
  }

  $testReset(): void {
    this._operations = undefined;
    this._duration = undefined;
  }
}
