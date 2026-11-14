import { afterEach, describe, expect, it, vi } from 'vitest';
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
  expect(item.native).toBeDefined();
  return seen.PrismaMariaDb.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
}

describe('[4.1] options of the leyyo driver that reach the database library', () => {
  it('[4.1.1] MySQL: ssl turns TLS on, the statement timeout limits every session', async () => {
    const config = await configOf({ ssl: true, statementTimeoutMs: 1500 });
    expect(config?.['ssl']).toBe(true);
    expect(config?.['sessionVariables']).toEqual({ max_execution_time: 1500 });
  });

  it('[4.1.2] MySQL: without the options nothing is added', async () => {
    const config = await configOf({});
    expect(config).not.toHaveProperty('ssl');
    expect(config).not.toHaveProperty('sessionVariables');
  });
});
