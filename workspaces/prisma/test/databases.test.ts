import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import { OrmPrisma, OrmPrismaHost, prismas } from '@leyyo/orm-prisma';
import { SearchMemory, searches } from '@leyyo/search';
import * as leyyoSql from '@leyyo/sql';
import { ormErrorMapper, ormSqlType } from '@leyyo/orm';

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
  $transaction<T>(work: (client: NoteClient) => Promise<T>): Promise<T>;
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
  testMatch.same(
    (await client.ormPrismaNote.findMany()).map((n) => n.title),
    ['Pick up milk'],
  );
  testMatch.same((await item.lookups('ormPrismaNote', { query: 'milk' })).items, [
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
      ormPrismaNote: { lookup: { name: 'title' }, search: { title: 'high' }, idType: 'number' },
    })
    .search()
    .attach();
  const host = new OrmPrismaHost();
  await host.resolve();
  return { item, host };
}

describe('SQLite', () => {
  test('[orm-t115] opens a database of its own through better-sqlite3 and has no leyyo connection', async () => {
    const folder = vitestKit.tempFolder({});
    const { item, host } = await start('sqlite', { file: folder.pathOf('notes.db') }, SqliteClient);
    assert.equal(item.isOwned, true);
    assert.throws(() => item.database, testMatch.error({ code: 'leyyo.orm.prisma.own-pool' }));
    await roundTrip(
      item,
      'CREATE TABLE orm_prisma_note (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)',
      'DROP TABLE IF EXISTS orm_prisma_note',
    );
    await host.close();
  });

  test('[orm-t275] a database that cannot be opened stops the start with the unavailable error of @leyyo/sql, and nothing stays open', async () => {
    const item = OrmPrisma.create()
      .configure('sqlite', { file: join(tmpdir(), 'leyyo-orm-no-such-folder', 'notes.db') })
      .client(SqliteClient)
      .attach();
    const refused = await testTool.rejectionOf(new OrmPrismaHost().resolve());
    assert.ok(refused instanceof leyyoSql.SqlUnavailableError);
    assert.throws(() => item.native);
  });

  test('[orm-t116] a rolled-back transaction never takes a write of another caller with it', async () => {
    const folder = vitestKit.tempFolder({});
    const { item, host } = await start(
      'sqlite',
      { file: folder.pathOf('serial.db') },
      SqliteClient,
    );
    try {
      const client = item.native as unknown as NoteClient;
      await client.$executeRawUnsafe(
        'CREATE TABLE orm_prisma_note (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)',
      );
      const rolledBack = client.$transaction(async (tx) => {
        await tx.ormPrismaNote.create({ data: { title: 'inside' } });
        await testTool.settle(50);
        throw new Error('roll back');
      });
      await testTool.settle(10);
      await client.ormPrismaNote.create({ data: { title: 'outside' } });
      await assert.rejects(rolledBack, /roll back/);
      testMatch.same(
        (await client.ormPrismaNote.findMany()).map((n) => n.title),
        ['outside'],
      );
    } finally {
      await host.close();
    }
  });

  test('[orm-t117] a second resolve while one runs reads the settings once; a close during it forgets them', async () => {
    const build = vi.spyOn(ormSqlType, 'build');
    try {
      const folder = vitestKit.tempFolder({});
      const item = OrmPrisma.create()
        .configure('sqlite', { file: folder.pathOf('once.db') })
        .client(SqliteClient)
        .attach();
      await Promise.all([item.resolve(), item.resolve(), item.close()]);
      assert.equal(build.mock.calls.length, 1);
      assert.throws(() => item.native, testMatch.error({ code: 'leyyo.orm.not-resolved' }));
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('MySQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-prisma',
    target: 'MySQL 8.4 (mysql:8.4)',
    kind: 'container',
  });
  test('[orm-t118] opens a pool of its own through mariadb from the driver settings', async () => {
    const { item, host } = await start('mysql', serverOf('SQL_MYSQL'), MysqlClient);
    assert.equal(item.isOwned, true);
    await roundTrip(
      item,
      'CREATE TABLE orm_prisma_note (id INT AUTO_INCREMENT PRIMARY KEY, title TEXT NOT NULL)',
      'DROP TABLE IF EXISTS orm_prisma_note',
    );
    await host.close();
  });
});

describe.skipIf(testTool.envOf('SQL_MSSQL')['host'] === undefined)('SQL Server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-prisma',
    target: 'SQL Server 2025 (mcr.microsoft.com/mssql/server:2025-latest)',
    kind: 'container',
  });
  test('[orm-t119] opens a pool of its own through mssql from the driver settings', async () => {
    const { item, host } = await start('mssql', serverOf('SQL_MSSQL'), MssqlClient);
    assert.equal(item.isOwned, true);
    await roundTrip(
      item,
      'CREATE TABLE orm_prisma_note (id INT IDENTITY(1,1) PRIMARY KEY, title NVARCHAR(400) NOT NULL)',
      "IF OBJECT_ID('orm_prisma_note') IS NOT NULL DROP TABLE orm_prisma_note",
    );
    await host.close();
  });
});

describe('database errors', () => {
  test('[orm-t120] a taken key is the duplicate class of @leyyo/sql, not P2002 of Prisma', async () => {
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
      assert.ok(duplicate !== undefined);
      await assert.rejects(client.ormPrismaNote.create({ data: { title: 'once' } }), duplicate);
      // The message has the params of its class, no placeholder left.
      const error = (await client.ormPrismaNote
        .create({ data: { title: 'once' } })
        .catch((e: unknown) => e)) as Error;
      assert.ok(!error.message.includes('{{'), error.message);
      assert.ok(error.message.includes('(create)'), error.message);
      // The fields of the key, never the value.
      testMatch.like((error as unknown as { params: object }).params, { fields: ['title'] });
      assert.ok(!JSON.stringify((error as unknown as { params: object }).params).includes('once'));
    } finally {
      await host.close();
    }
  });
});
