import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, envSource, Injectable, type DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  InjectPrisma,
  OrmPrisma,
  OrmPrismaHost,
  ormPrismaMetrics,
  prismas,
} from '@leyyo/orm-prisma';
import { SearchMemory, searches } from '@leyyo/search';
import { sqls } from '@leyyo/sql';
import { SqlPostgres, SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';
import { PrismaClient } from './fixture/client/client.ts';
import { metricsRecorder } from '../../../test/support.ts';

const OPTIONS: SqlPostgresOptions = {
  host: 'localhost',
  database: 'x',
  user: 'x',
  password: 'x',
};

afterEach(() => {
  prismas.$testReset();
  sqls.$testReset();
  ormPrismaMetrics.$testReset();
  searches.$testReset();
});

describe('[2.1] setup', () => {
  it('[2.1.1] attaches an instance under its name, main by default', () => {
    const main = OrmPrisma.create().configure('postgres', OPTIONS).client(PrismaClient).attach();
    const reports = OrmPrisma.create('reports')
      .client(PrismaClient)
      .configure('postgres', OPTIONS)
      .attach();
    expect(main.name).toBe('main');
    expect(main.type).toBe('postgres');
    expect(prismas.get()).toBe(main);
    expect(prismas.get('reports')).toBe(reports);
  });

  it('[2.1.2] needs .configure(...) and .client(...)', () => {
    const noType = testTool.errorOf(() =>
      OrmPrisma.create().client(PrismaClient).attach(),
    ) as DeveloperError;
    expect(noType.code).toBe('leyyo.orm.missing-options');
    expect(noType.params).toMatchObject({ kind: 'prisma', method: 'configure' });
    prismas.$testReset();
    const noClient = testTool.errorOf(() =>
      OrmPrisma.create().configure('postgres', OPTIONS).attach(),
    ) as DeveloperError;
    expect(noClient.params).toMatchObject({ method: 'client' });
  });

  it('[2.1.3] refuses an unknown type, a repeated method and the adapter in .native(...)', () => {
    const unknown = testTool.errorOf(() =>
      OrmPrisma.create().configure('oracle' as 'postgres', OPTIONS),
    ) as DeveloperError;
    expect(unknown.code).toBe('leyyo.orm.prisma.unknown-type');
    expect(unknown.params).toMatchObject({
      type: 'oracle',
      known: ['postgres', 'mysql', 'mssql', 'sqlite'],
    });
    const setup = OrmPrisma.create('again').configure('postgres', OPTIONS);
    expect(testTool.codeOf(() => setup.configure('postgres', OPTIONS))).toBe(
      'leyyo.orm.repeated-option',
    );
    const adapter = testTool.errorOf(() =>
      OrmPrisma.create('adapter').native({ adapter: {} } as unknown as Record<string, unknown>),
    ) as DeveloperError;
    expect(adapter.code).toBe('leyyo.orm.prisma.reserved-option');
  });

  it('[2.1.4] the connection is known only after bootstrap', () => {
    const item = OrmPrisma.create().configure('postgres', OPTIONS).client(PrismaClient).attach();
    expect(testTool.codeOf(() => item.database)).toBe('leyyo.orm.not-resolved');
    expect(testTool.codeOf(() => item.native)).toBe('leyyo.orm.not-resolved');
  });

  it('[2.1.5] a setup left without attach() and its options stops the start', async () => {
    OrmPrisma.create('lost');
    await expect(new OrmPrismaHost().resolve()).rejects.toMatchObject({
      code: 'leyyo.orm.missing-options',
    });
  });

  it('[2.1.6] @InjectPrisma reads the pool on every access', () => {
    @Injectable()
    class Notes {
      @InjectPrisma('notes') accessor db!: OrmPrisma<PrismaClient>;
    }
    const notes = new Notes();
    expect(testTool.codeOf(() => notes.db)).toBe('leyyo.orm.not-found');
    const item = OrmPrisma.create('notes')
      .configure('postgres', OPTIONS)
      .client(PrismaClient)
      .attach();
    expect(notes.db).toBe(item);
  });
});

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('SQL_POSTGRES')['host'] !== undefined;

describe.skipIf(!isSet)('[2.2] PostgreSQL server', () => {
  let options: SqlPostgresOptions;

  beforeAll(() => {
    config.load({ sources: [envSource()] });
    options = config.get(SqlPostgresConfig);
  });

  /** Creates the table of the tests and returns a note written and read back through Prisma. */
  const roundTrip = async (client: PrismaClient, title: string): Promise<string | undefined> => {
    await client.$executeRawUnsafe(
      'CREATE TABLE IF NOT EXISTS orm_prisma_note (id SERIAL PRIMARY KEY, title TEXT NOT NULL)',
    );
    const created = await client.ormPrismaNote.create({ data: { title } });
    const found = await client.ormPrismaNote.findUnique({ where: { id: created.id } });
    await client.ormPrismaNote.delete({ where: { id: created.id } });
    return found?.title;
  };

  it('[2.2.1] opens a connection of its own and closes it', async () => {
    const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
    const host = new OrmPrismaHost();
    await host.resolve();
    expect(item.isOwned).toBe(true);
    expect(sqls.list()).toEqual([]);
    expect(await roundTrip(item.native, 'own')).toBe('own');
    const database = item.database;
    await host.close();
    await expect(database.ping()).rejects.toBeDefined();
  });

  it('[2.2.2] shares an attached connection with the same parameters and leaves it open', async () => {
    const database = SqlPostgres.create().configure(options).attach();
    await database.connect();
    try {
      const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
      const host = new OrmPrismaHost();
      await host.resolve();
      expect(item.isOwned).toBe(false);
      expect(item.database).toBe(database);
      expect(await roundTrip(item.native, 'shared')).toBe('shared');
      await host.close();
      await expect(database.ping()).resolves.toBeUndefined();
    } finally {
      await database.close();
    }
  });

  it('[2.2.3] opens its own connection when the parameters differ', async () => {
    const database = SqlPostgres.create('other')
      .configure({ ...options, pool: { max: 3 } })
      .attach();
    await database.connect();
    try {
      const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
      const host = new OrmPrismaHost();
      await host.resolve();
      expect(item.isOwned).toBe(true);
      await host.close();
    } finally {
      await database.close();
    }
  });

  it('[2.2.4] measures the operations of the client, raw ones as raw', async () => {
    const { factory, counted } = metricsRecorder();
    ormPrismaMetrics.attach(factory);
    const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
    const host = new OrmPrismaHost();
    await host.resolve();
    try {
      expect(await roundTrip(item.native, 'measured')).toBe('measured');
      await expect(item.native.ormPrismaNote.create({ data: {} as never })).rejects.toBeDefined();
    } finally {
      await host.close();
    }
    expect(counted).toEqual([
      'prisma_operations_total connection=main,model=raw,operation=$executeRawUnsafe,result=ok',
      'prisma_operations_total connection=main,model=OrmPrismaNote,operation=create,result=ok',
      'prisma_operations_total connection=main,model=OrmPrismaNote,operation=findUnique,result=ok',
      'prisma_operations_total connection=main,model=OrmPrismaNote,operation=delete,result=ok',
      'prisma_operations_total connection=main,model=OrmPrismaNote,operation=create,result=error',
    ]);
  });

  it('[2.2.5] keeps the search index of a model current and answers pairs from it', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmPrisma.create()
      .configure('postgres', options)
      .client(PrismaClient)
      .listings({
        ormPrismaNote: { pair: { name: 'title' }, search: { title: 'high' }, idType: 'number' },
      })
      .search()
      .attach();
    const host = new OrmPrismaHost();
    await host.resolve();
    try {
      const notes = item.native.ormPrismaNote;
      await item.native.$executeRawUnsafe(
        'CREATE TABLE IF NOT EXISTS orm_prisma_note (id SERIAL PRIMARY KEY, title TEXT NOT NULL)',
      );
      await notes.deleteMany({});
      const first = await notes.create({ data: { title: 'Buy apples' }, select: { id: true } });
      const second = await notes.create({ data: { title: 'Fix the car' } });
      const found = await item.pairs('ormPrismaNote', { query: 'apples' });
      expect(found.items).toEqual([{ id: String(first.id), name: 'Buy apples' }]);
      await notes.update({ where: { id: second.id }, data: { title: 'Fix the bike' } });
      expect((await item.pairs('ormPrismaNote', { query: 'bike' })).items.map((p) => p.id)).toEqual(
        [String(second.id)],
      );
      await notes.delete({ where: { id: second.id } });
      expect((await item.pairs('ormPrismaNote', { query: 'bike' })).items).toEqual([]);
      const made = await notes.createManyAndReturn({ data: [{ title: 'Paint the fence' }] });
      expect((await item.search('ormPrismaNote', { query: 'fence' })).items).toEqual(made);
      expect((await item.pairs('ormPrismaNote')).pagination.total).toBe(2);
      expect(await item.pairsOf('ormPrismaNote', [String(first.id)])).toEqual([
        { id: String(first.id), name: 'Buy apples' },
      ]);
      expect(await item.reindex('ormPrismaNote')).toBe(2);
      expect(() => item.listing('missing')).toThrow(
        /model missing of the Prisma instance "main" has no listing/,
      );
      await notes.deleteMany({});
    } finally {
      await host.close();
    }
  });

  it('[2.2.6] the index follows a commit, never a rollback, and its failure never fails the write', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmPrisma.create()
      .configure('postgres', options)
      .client(PrismaClient)
      .listings({
        ormPrismaNote: { pair: { name: 'title' }, search: { title: 'high' }, idType: 'number' },
      })
      .search()
      .attach();
    const host = new OrmPrismaHost();
    await host.resolve();
    const notes = item.native.ormPrismaNote;
    try {
      await item.native.$executeRawUnsafe(
        'CREATE TABLE IF NOT EXISTS orm_prisma_note (id SERIAL PRIMARY KEY, title TEXT NOT NULL)',
      );
      await notes.deleteMany({});
      await expect(
        item.native.$transaction(async (tx) => {
          await tx.ormPrismaNote.create({ data: { title: 'Rolled back' } });
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');
      expect((await item.pairs('ormPrismaNote', { query: 'rolled' })).pagination.total).toBe(0);
      // A row created in the transaction is read back and indexed once the transaction commits.
      const created = await item.native.$transaction(async (tx) => {
        const note = await tx.ormPrismaNote.create({ data: { title: 'Committed' } });
        await tx.ormPrismaNote.update({
          where: { id: note.id },
          data: { title: 'Committed twice' },
        });
        return note;
      });
      expect((await item.pairs('ormPrismaNote', { query: 'twice' })).items).toEqual([
        { id: String(created.id), name: 'Committed twice' },
      ]);
      vi.spyOn(engine, 'upsert').mockRejectedValue(new Error('engine down'));
      const down = await notes.create({ data: { title: 'While down' } });
      expect(await notes.findUnique({ where: { id: down.id } })).not.toBeNull();
    } finally {
      vi.restoreAllMocks();
      await notes.deleteMany({});
      await host.close();
    }
  });
});

describe('[2.3] metrics', () => {
  it('[2.3.1] counts and observes an operation once attached, once', () => {
    const first = metricsRecorder();
    const second = metricsRecorder();
    ormPrismaMetrics.executed('main', 'note', 'findUnique', 'ok', 0.1);
    ormPrismaMetrics.attach(first.factory);
    ormPrismaMetrics.attach(second.factory);
    ormPrismaMetrics.executed('main', 'note', 'findUnique', 'error', 0.1);
    expect(first.counted).toEqual([
      'prisma_operations_total connection=main,model=note,operation=findUnique,result=error',
    ]);
    expect(first.observed).toEqual([
      'prisma_operation_duration_seconds connection=main,model=note,operation=findUnique',
    ]);
    expect(second.counted).toEqual([]);
  });
});
