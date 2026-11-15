import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import { OrmPrisma, OrmPrismaHost, prismas } from '@leyyo/orm-prisma';
import { SearchMemory, searches } from '@leyyo/search';
import * as leyyoSql from '@leyyo/sql';
import { ormErrorMapper } from '@leyyo/orm';

import { PrismaClient as MssqlClient } from './fixture/client-sqlserver/client.ts';
import { PrismaClient as MysqlClient } from './fixture/client-mysql/client.ts';
import { PrismaClient as SqliteClient } from './fixture/client-sqlite/client.ts';
import { serverOf } from '../../../test/support.ts';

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
    const folder = vitestKit.tempFolder({});
    const { item, host } = await start('sqlite', { file: folder.pathOf('notes.db') }, SqliteClient);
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
  });
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('[3.2] MySQL server', () => {
  it('[3.2.1] opens a pool of its own through mariadb from the driver settings', async () => {
    const { item, host } = await start('mysql', serverOf('SQL_MYSQL'), MysqlClient);
    expect(item.isOwned).toBe(true);
    await roundTrip(
      item,
      'CREATE TABLE orm_prisma_note (id INT AUTO_INCREMENT PRIMARY KEY, title TEXT NOT NULL)',
      'DROP TABLE IF EXISTS orm_prisma_note',
    );
    await host.close();
  });
});

describe.skipIf(testTool.envOf('SQL_MSSQL')['host'] === undefined)('[3.3] SQL Server', () => {
  it('[3.3.1] opens a pool of its own through mssql from the driver settings', async () => {
    const { item, host } = await start('mssql', serverOf('SQL_MSSQL'), MssqlClient);
    expect(item.isOwned).toBe(true);
    await roundTrip(
      item,
      'CREATE TABLE orm_prisma_note (id INT IDENTITY(1,1) PRIMARY KEY, title NVARCHAR(400) NOT NULL)',
      "IF OBJECT_ID('orm_prisma_note') IS NOT NULL DROP TABLE orm_prisma_note",
    );
    await host.close();
  });
});

describe('[3.4] database errors', () => {
  it('[3.4.1] a taken key is the duplicate class of @leyyo/sql, not P2002 of Prisma', async () => {
    const duplicate = ormErrorMapper.sqlClassesOf(leyyoSql).duplicate;
    const folder = vitestKit.tempFolder({});
    const { item, host } = await start('sqlite', { file: folder.pathOf('keys.db') }, SqliteClient);
    try {
      const client = item.native as unknown as NoteClient;
      await client.$executeRawUnsafe(
        'CREATE TABLE orm_prisma_note (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)',
      );
      await client.$executeRawUnsafe(
        'CREATE UNIQUE INDEX ix_orm_prisma_note ON orm_prisma_note (title)',
      );
      await client.ormPrismaNote.create({ data: { title: 'once' } });
      await expect(client.ormPrismaNote.create({ data: { title: 'once' } })).rejects.toBeInstanceOf(
        duplicate,
      );
    } finally {
      await host.close();
    }
  });
});
