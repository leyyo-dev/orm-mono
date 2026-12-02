import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { OrmPrisma, OrmPrismaHost, prismas } from '@leyyo/orm-prisma';

// Prisma's adapters that open their own pool, recording the configs they were made with.
const seen = vi.hoisted(() => ({ PrismaMariaDb: vi.fn(), PrismaMssql: vi.fn() }));

vi.mock('@prisma/adapter-mariadb', () => ({ PrismaMariaDb: seen.PrismaMariaDb }));
vi.mock('@prisma/adapter-mssql', () => ({ PrismaMssql: seen.PrismaMssql }));

/** A client class that only keeps its adapter. */
class FakeClient {
  readonly adapter: unknown;
  constructor(options: { adapter: unknown }) {
    this.adapter = options.adapter;
  }
  $queryRawUnsafe(): Promise<unknown> {
    return Promise.resolve([]);
  }
  $extends(): this {
    return this;
  }
}

afterEach(() => {
  prismas.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
  seen.PrismaMariaDb.mockClear();
  seen.PrismaMssql.mockClear();
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

const OFF = { host: 'db.invalid', database: 'shop', user: 'app', password: 'secret' };

/** Attaches an instance of `type` with `options`. */
function attach(
  type: 'mysql' | 'mssql',
  options: object,
  name?: string,
): { readonly native: unknown } {
  return OrmPrisma.create(name)
    .configure(type, { ...OFF, ...options })
    .client(FakeClient as never)
    .attach();
}

describe('transport policy (common-1660)', () => {
  test('[orm-t204] off loopback a pool of its own without TLS is refused at attach in production; the defaults encrypt and verify', async () => {
    load('production');
    for (const type of ['mysql', 'mssql'] as const) {
      assert.equal(
        testTool.codeOf(() => {
          attach(type, { ssl: false });
        }),
        'leyyo.core.transport.refused',
      );
      prismas.$testReset();
    }
    const items = [attach('mysql', {}, 'mysql'), attach('mssql', {}, 'mssql')];
    await new OrmPrismaHost().resolve();
    items.forEach((i) => {
      assert.notEqual(i.native, undefined);
    });
    assert.equal((seen.PrismaMariaDb.mock.calls[0]?.[0] as { ssl?: unknown }).ssl, true);
    testMatch.like(seen.PrismaMssql.mock.calls[0]?.[0], {
      options: { encrypt: true, trustServerCertificate: false },
    });
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[orm-t205] an exception with a reason is accepted in production; a blank one is refused', () => {
    load('production');
    attach('mssql', { ssl: false, insecure: { reason: 'a closed network' } }, 'reports');
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'mssql', name: 'reports', tls: 'none', reason: 'a closed network' },
    ]);
    assert.equal(
      testTool.codeOf(() => {
        attach('mysql', { ssl: false, insecure: { reason: '' } }, 'blank');
      }),
      'leyyo.core.transport.no-reason',
    );
  });

  test('[orm-t206] on loopback nothing changes: SQL Server stays plain and trusted without ssl, MySQL without TLS', async () => {
    load('production');
    const items = [
      attach('mysql', { host: '127.0.0.1' }, 'mysql'),
      attach('mssql', { host: 'localhost' }, 'mssql'),
    ];
    await new OrmPrismaHost().resolve();
    items.forEach((i) => {
      assert.notEqual(i.native, undefined);
    });
    assert.equal('ssl' in (seen.PrismaMariaDb.mock.calls[0]?.[0] as object), false);
    testMatch.like(seen.PrismaMssql.mock.calls[0]?.[0], {
      options: { encrypt: false, trustServerCertificate: true },
    });
    testMatch.same(transportPolicy.exceptions(), []);
  });
});
