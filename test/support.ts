// Helpers the tests of every workspace share; each test file imports what it needs.
import { drainNeeds, healthChecks, metricFactory, type MetricLabels } from '@leyyo/core';
import { testTool, type RecordingInfra } from '@leyyo/core/testing';

/** The recorder of the core's metrics, read as `name label=value,...`. */
export interface MetricsRecorder {
  /** The recorder plugged into `healthChecks`, `metricFactory` and `drainNeeds`. */
  readonly infra: RecordingInfra;
  /** Every count so far. */
  counted(): string[];
  /** Every observation so far. */
  observed(): string[];
}

/**
 * Plugs `testTool.infra()` into the core and reads what the metrics measured; `infraReset()`
 * unplugs it after the test.
 */
export function metricsRecorder(): MetricsRecorder {
  const infra = testTool.infra();
  const key = (name: string, labels: MetricLabels): string =>
    `${name} ${Object.entries(labels)
      .map(([k, v]) => `${k}=${v}`)
      .join(',')}`;
  const of = (op: 'inc' | 'observe'): string[] =>
    [...infra.metrics.values()].flatMap((m) =>
      m.calls.filter((c) => c.op === op).map((c) => key(m.spec.name, c.labels)),
    );
  return { infra, counted: () => of('inc'), observed: () => of('observe') };
}

/**
 * Unplugs the recorder and forgets the checks, metrics and drain needs of the core, so the
 * metrics of an adapter are created again after its own `$testReset`.
 */
export function infraReset(): void {
  healthChecks.$testReset();
  metricFactory.$testReset();
  drainNeeds.$testReset();
}

/** The options of a SQL server from the keys of its driver's config: `SQL_MYSQL_HOST`, ... */
export function serverOf(prefix: string): object {
  const env = testTool.envOf(prefix);
  return {
    host: env['host'] ?? '',
    port: Number(env['port']),
    database: env['database'] ?? '',
    user: env['user'] ?? '',
    password: env['password'],
  };
}
