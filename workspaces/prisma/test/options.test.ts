import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { OrmPrisma, OrmPrismaHost, prismas } from '@leyyo/orm-prisma';

// Prisma's MariaDB adapter, recording the configs it was made with.
const seen = vi.hoisted(() => ({ PrismaMariaDb: vi.fn() }));

vi.mock('@prisma/adapter-mariadb', () => ({ PrismaMariaDb: seen.PrismaMariaDb }));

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

const SERVER = { host: 'db.test', port: 4406, database: 'shop', user: 'app', password: 'secret' };

afterEach(() => {
  prismas.$testReset();
  seen.PrismaMariaDb.mockClear();
});

/** The config of the MariaDB adapter of a MySQL instance with the given options. */
async function configOf(options: object): Promise<Record<string, unknown> | undefined> {
  const item = OrmPrisma.create()
    .configure('mysql', { ...SERVER, ...options })
    .client(FakeClient as never)
    .attach();
  await new OrmPrismaHost().resolve();
  assert.notEqual(item.native, undefined);
  return seen.PrismaMariaDb.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
}

describe('options of the leyyo driver that reach the database library', () => {
  test('[orm-t122] MySQL: ssl turns TLS on, the statement timeout limits every session', async () => {
    const config = await configOf({ ssl: true, statementTimeoutMs: 1500 });
    assert.equal(config?.['ssl'], true);
    testMatch.same(config['sessionVariables'], { max_execution_time: 1500 });
  });

  test('[orm-t123] MySQL: without the options verified TLS off loopback (common-1660), and the 5-minute default limits every session', async () => {
    const config = await configOf({});
    assert.equal(config?.['ssl'], true);
    testMatch.same(config['sessionVariables'], { max_execution_time: 300_000 });
  });

  test('[orm-t124] MySQL: the pool waits for a free connection at most pool.acquireTimeoutMs, 10 s by default', async () => {
    assert.equal((await configOf({}))?.['acquireTimeout'], 10_000);
    prismas.$testReset();
    seen.PrismaMariaDb.mockClear();
    assert.equal((await configOf({ pool: { acquireTimeoutMs: 500 } }))?.['acquireTimeout'], 500);
  });
});
