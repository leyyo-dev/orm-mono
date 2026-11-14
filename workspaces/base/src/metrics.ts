import { testResets } from '@leyyo/core';
import type { OrmResult } from './orm-result.ts';

/** A counter of `@leyyo/app-infra`, as far as the adapters use it. */
export interface OrmMetricCounter {
  /** Adds `value` (1 by default) under the labels. */
  inc(labels: Readonly<Record<string, string>>, value?: number): void;
}

/** A histogram of `@leyyo/app-infra`, as far as the adapters use it. */
export interface OrmMetricHistogram {
  /** Records a value under the labels. */
  observe(labels: Readonly<Record<string, string>>, value: number): void;
}

/** The config of a metric: its name, its help text and its label names. */
export interface OrmMetricConfig {
  readonly name: string;
  readonly help: string;
  readonly labelNames: readonly string[];
}

/**
 * The part of `metrics` of `@leyyo/app-infra` the adapters need; an adapter's host hands it over
 * only when the application has imported `@leyyo/app-infra`, so the adapters never load it.
 */
export interface OrmMetricFactory {
  /** Creates a counter. */
  createCounter(config: OrmMetricConfig): OrmMetricCounter;
  /** Creates a histogram. */
  createHistogram(config: OrmMetricConfig): OrmMetricHistogram;
}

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
 * The Prometheus metrics of an adapter's instances. Nothing is measured until the host attaches
 * them, which it does only when the application has imported `@leyyo/app-infra`.
 */
export interface OrmMetrics {
  /** Creates the metrics once; later calls do nothing. */
  attach(factory: OrmMetricFactory): void;
  /** Only for tests: forgets the metrics, so another factory can be attached. */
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
  private _operations: OrmMetricCounter | undefined;
  private _duration: OrmMetricHistogram | undefined;

  /** Takes the names of the metrics and registers the reset under `names.resetKey`. */
  constructor(names: OrmMetricNames) {
    this._names = names;
    // Back to the start in a test: testResets.$testRun() of @leyyo/core.
    testResets.register(names.resetKey, () => {
      this.$testReset();
    });
  }

  attach(factory: OrmMetricFactory): void {
    if (this._operations !== undefined) {
      return;
    }
    const { total, duration, labelNames } = this._names;
    this._operations = factory.createCounter({ ...total, labelNames: [...labelNames, 'result'] });
    this._duration = factory.createHistogram({ ...duration, labelNames });
  }

  /**
   * The statement label of a SQL query: its first keyword in lowercase (`select`, `insert`, ...,
   * `start` and `begin` of a transaction), `other` for any other; never the query.
   */
  static statementOf(sql: string): string {
    const keyword = /^\s*(\w+)/.exec(sql)?.[1]?.toLowerCase() ?? '';
    return STATEMENTS.includes(keyword) ? keyword : 'other';
  }

  /** Counts an operation by how it ended and observes how long it took, once attached. */
  record(labels: Readonly<Record<string, string>>, result: OrmResult, seconds: number): void {
    this._operations?.inc({ ...labels, result });
    this._duration?.observe(labels, seconds);
  }

  $testReset(): void {
    this._operations = undefined;
    this._duration = undefined;
  }
}
