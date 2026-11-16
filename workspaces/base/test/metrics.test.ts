import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { healthChecks, testResets } from '@leyyo/core';
import { OrmMetricsImpl, ormInfra } from '@leyyo/orm';

afterEach(async () => {
  await testResets.$testRun();
});

const names = {
  total: { name: 'test_queries_total', help: 'Queries' },
  duration: { name: 'test_query_duration_seconds', help: 'Durations' },
  labelNames: ['connection', 'statement'],
  resetKey: 'test.orm.metrics',
};

describe('[6.1] metrics of an adapter', () => {
  test('[6.1.1] nothing is measured before attach; the counter adds result, the histogram not', () => {
    const metrics = new OrmMetricsImpl(names);
    metrics.record({ connection: 'main', statement: 'select' }, 'ok', 1);
    const infra = testTool.infra();
    testMatch.same(
      [...infra.metrics.values()].map((m) => m.spec.labelNames),
      [
        ['connection', 'statement', 'result'],
        ['connection', 'statement'],
      ],
    );
    metrics.record({ connection: 'main', statement: 'insert' }, 'error', 0.5);
    testMatch.same(
      [...infra.metrics.values()].flatMap((m) =>
        m.calls.map((c) => [m.spec.name, { ...c.labels }, c.value]),
      ),
      [
        ['test_queries_total', { connection: 'main', statement: 'insert', result: 'error' }, 1],
        ['test_query_duration_seconds', { connection: 'main', statement: 'insert' }, 0.5],
      ],
    );
  });

  test('[6.1.2] the reset of testResets forgets the metrics, so another factory attaches', async () => {
    const metrics = new OrmMetricsImpl({ ...names, resetKey: 'test.orm.metrics-2' });
    testTool.infra();
    metrics.record({ connection: 'main', statement: 'select' }, 'ok', 1);
    await testResets.$testRun();
    const infra = testTool.infra();
    metrics.record({ connection: 'main', statement: 'select' }, 'ok', 2);
    assert.equal(
      [...infra.metrics.values()].reduce((sum, m) => sum + m.calls.length, 0),
      2,
    );
  });

  test('[6.1.3] a SQL statement is labelled by its first keyword, else other', () => {
    assert.equal(OrmMetricsImpl.statementOf('  SELECT 1'), 'select');
    assert.equal(OrmMetricsImpl.statementOf('START TRANSACTION'), 'start');
    assert.equal(OrmMetricsImpl.statementOf('BEGIN'), 'begin');
    assert.equal(OrmMetricsImpl.statementOf('PRAGMA x'), 'other');
    assert.equal(OrmMetricsImpl.statementOf(''), 'other');
  });
});

describe('[6.2] infra of the hosts', () => {
  test('[6.2.1] attaches the metrics and registers a check per instance once, none for shared ones', () => {
    const infra = testTool.infra();
    const ping = (): Promise<void> => Promise.resolve();
    const target = {
      tech: 'test',
      checks: [
        ['main', ping],
        ['shared', undefined],
      ] as const,
    };
    ormInfra.attach(target);
    ormInfra.attach({ ...target, checks: [...target.checks, ['other', ping]] });
    testMatch.same([...infra.checks.keys()], ['orm-test-main', 'orm-test-other']);
    assert.equal(infra.checks.get('orm-test-main')?.critical, false);
    assert.ok(healthChecks.has('orm-test-other'));
  });
});
