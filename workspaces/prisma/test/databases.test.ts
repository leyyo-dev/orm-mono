import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { OrmPrisma, OrmPrismaHost, prismas } from '@leyyo/orm-prisma';
import { SearchMemory, searches } from '@leyyo/search';
import { PrismaClient as MssqlClient } from './fixture/client-sqlserver/client.ts';
import { PrismaClient as MysqlClient } from './fixture/client-mysql/client.ts';
import { PrismaClient as SqliteClient } from './fixture/client-sqlite/client.ts';

afterEach(() => {
  prismas.$testReset();
  searches.$testReset();
});

/** The part of a generated client the tests use. */
interface NoteClient {
  $executeRawUnsafe(sql: string): Promise<unknown>;
  ormPrismaNote: {
    create(args: { data: { title: string } }): Promise<{ id: number; title: string }>;
    findMany(): Promise<{ id: number; title: string }[]>;
    deleteMany(): Promise<unknown>;
  };
}

/** Makes the table, writes, reads, searches a note, and drops the table. */
async function roundTrip(item: OrmPrisma, create: string, drop: string): Promise<void> {
  const client = item.native as unknown as NoteClient;
  await client.$executeRawUnsafe(drop);
  await client.$executeRawUnsafe(create);
  const note = await client.ormPrismaNote.create({ data: { title: 'Pick up milk' } });
  expect((await client.ormPrismaNote.findMany()).map((n) => n.title)).toEqual(['Pick up milk']);
  expect((await item.pairs('ormPrismaNote', { query: 'milk' })).items).toEqual([
    { id: String(note.id), name: 'Pick up milk' },
  ]);
  await item.ping();
  await client.$executeRawUnsafe(drop);
}

/** Attaches an instance with a listing and a memory engine, and starts it. */
async function start(
  type: 'mysql' | 'mssql' | 'sqlite',
  options: object,
  client: unknown,
): Promise<{ item: OrmPrisma; host: OrmPrismaHost }> {
  const engine = SearchMemory.create().configure({}).attach();
  await engine.connect();
  const item = OrmPrisma.create()
    .configure(type, options as never)
    .client(client as never)
    .listings({
      ormPrismaNote: { pair: { name: 'title' }, search: { title: 'high' }, idType: 'number' },
    })
    .search()
    .attach();
  const host = new OrmPrismaHost();
  await host.resolve();
  return { item, host };
}

describe('[3.1] SQLite', () => {
  it('[3.1.1] opens a database of its own through better-sqlite3 and has no leyyo connection', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'orm-prisma-'));
    try {
      const { item, host } = await start(
        'sqlite',
        { file: join(folder, 'notes.db') },
        SqliteClient,
      );
      expect(item.isOwned).toBe(true);
      expect(() => item.database).toThrow(
        expect.objectContaining({ code: 'leyyo.orm.prisma.own-pool' }) as DeveloperError,
      );
      await roundTrip(
        item,
        'CREATE TABLE orm_prisma_note (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)',
        'DROP TABLE IF EXISTS orm_prisma_note',
      );
      await host.close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

const env = process.env;

/** The options of a SQL server from the `{prefix}_*` keys of its driver's config. */
const server = (prefix: string): object => ({
  host: env[`${prefix}_HOST`] ?? '',
  port: Number(env[`${prefix}_PORT`]),
  database: env[`${prefix}_DATABASE`] ?? '',
  user: env[`${prefix}_USER`] ?? '',
  password: env[`${prefix}_PASSWORD`],
});

describe.skipIf(env['SQL_MYSQL_HOST'] === undefined)('[3.2] MySQL server', () => {
  it('[3.2.1] opens a pool of its own through mariadb from the driver settings', async () => {
    const { item, host } = await start('mysql', server('SQL_MYSQL'), MysqlClient);
    expect(item.isOwned).toBe(true);
    await roundTrip(
      item,
      'CREATE TABLE orm_prisma_note (id INT AUTO_INCREMENT PRIMARY KEY, title TEXT NOT NULL)',
      'DROP TABLE IF EXISTS orm_prisma_note',
    );
    await host.close();
  });
});

describe.skipIf(env['SQL_MSSQL_HOST'] === undefined)('[3.3] SQL Server', () => {
  it('[3.3.1] opens a pool of its own through mssql from the driver settings', async () => {
    const { item, host } = await start('mssql', server('SQL_MSSQL'), MssqlClient);
    expect(item.isOwned).toBe(true);
    await roundTrip(
      item,
      'CREATE TABLE orm_prisma_note (id INT IDENTITY(1,1) PRIMARY KEY, title NVARCHAR(400) NOT NULL)',
      "IF OBJECT_ID('orm_prisma_note') IS NOT NULL DROP TABLE orm_prisma_note",
    );
    await host.close();
  });
});
