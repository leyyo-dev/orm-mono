import { describe, expect, it } from 'vitest';
import { testResets } from '@leyyo/core';
import { OrmMetricsImpl, ormInfra, type OrmMetricConfig, type OrmMetricFactory } from '@leyyo/orm';

/** A factory that keeps the configs and every value recorded, by metric name. */
function recordingFactory(): {
  factory: OrmMetricFactory;
  configs: OrmMetricConfig[];
  values: [string, Record<string, string>, number][];
} {
  const configs: OrmMetricConfig[] = [];
  const values: [string, Record<string, string>, number][] = [];
  const factory: OrmMetricFactory = {
    createCounter: (config) => {
      configs.push(config);
      return { inc: (labels, value = 1) => values.push([config.name, { ...labels }, value]) };
    },
    createHistogram: (config) => {
      configs.push(config);
      return { observe: (labels, value) => values.push([config.name, { ...labels }, value]) };
    },
  };
  return { factory, configs, values };
}

const names = {
  total: { name: 'test_queries_total', help: 'Queries' },
  duration: { name: 'test_query_duration_seconds', help: 'Durations' },
  labelNames: ['connection', 'statement'],
  resetKey: 'test.orm.metrics',
};

describe('[6.1] metrics of an adapter', () => {
  it('[6.1.1] nothing is measured before attach; the counter adds result, the histogram not', () => {
    const metrics = new OrmMetricsImpl(names);
    metrics.record({ connection: 'main', statement: 'select' }, 'ok', 1);
    const { factory, configs, values } = recordingFactory();
    metrics.attach(factory);
    metrics.attach(recordingFactory().factory);
    expect(configs.map((c) => c.labelNames)).toEqual([
      ['connection', 'statement', 'result'],
      ['connection', 'statement'],
    ]);
    metrics.record({ connection: 'main', statement: 'insert' }, 'error', 0.5);
    expect(values).toEqual([
      ['test_queries_total', { connection: 'main', statement: 'insert', result: 'error' }, 1],
      ['test_query_duration_seconds', { connection: 'main', statement: 'insert' }, 0.5],
    ]);
  });

  it('[6.1.2] the reset of testResets forgets the metrics, so another factory attaches', async () => {
    const metrics = new OrmMetricsImpl({ ...names, resetKey: 'test.orm.metrics-2' });
    metrics.attach(recordingFactory().factory);
    await testResets.$testRun();
    const { factory, values } = recordingFactory();
    metrics.attach(factory);
    metrics.record({ connection: 'main', statement: 'select' }, 'ok', 2);
    expect(values).toHaveLength(2);
  });

  it('[6.1.3] a SQL statement is labelled by its first keyword, else other', () => {
    expect(OrmMetricsImpl.statementOf('  SELECT 1')).toBe('select');
    expect(OrmMetricsImpl.statementOf('START TRANSACTION')).toBe('start');
    expect(OrmMetricsImpl.statementOf('BEGIN')).toBe('begin');
    expect(OrmMetricsImpl.statementOf('PRAGMA x')).toBe('other');
    expect(OrmMetricsImpl.statementOf('')).toBe('other');
  });
});

describe('[6.2] infra of the hosts', () => {
  it('[6.2.1] attaches the metrics and registers a check per instance once, none for shared ones', () => {
    const registered: string[] = [];
    const { factory, configs } = recordingFactory();
    const infra = {
      metrics: factory,
      health: { register: (check: { name: string }) => registered.push(check.name) },
    };
    const metrics = new OrmMetricsImpl({ ...names, resetKey: 'test.orm.metrics-3' });
    const ping = (): Promise<void> => Promise.resolve();
    const target = {
      tech: 'test',
      metrics,
      checks: [
        ['main', ping],
        ['shared', undefined],
      ] as const,
    };
    ormInfra.attach(infra, target);
    ormInfra.attach(infra, { ...target, checks: [...target.checks, ['other', ping]] });
    expect(registered).toEqual(['orm-test-main', 'orm-test-other']);
    expect(configs).toHaveLength(2);
  });
});
