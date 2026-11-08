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
