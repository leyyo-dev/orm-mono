import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, envSource, Injectable, type DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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
import { vitestKit } from '@leyyo/test/vitest';
import { PrismaClient } from './fixture/client/client.ts';
import { infraReset, metricsRecorder } from '../../../test/support.ts';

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
  infraReset();
  searches.$testReset();
});

describe('setup', () => {
  test('[orm-t125] attaches an instance under its name, main by default', () => {
    const main = OrmPrisma.create().configure('postgres', OPTIONS).client(PrismaClient).attach();
    const reports = OrmPrisma.create('reports')
      .client(PrismaClient)
      .configure('postgres', OPTIONS)
      .attach();
    assert.equal(main.name, 'main');
    assert.equal(main.type, 'postgres');
    assert.equal(prismas.get(), main);
    assert.equal(prismas.get('reports'), reports);
  });

  test('[orm-t126] needs .configure(...) and .client(...)', () => {
    const noType = testTool.errorOf(() =>
      OrmPrisma.create().client(PrismaClient).attach(),
    ) as DeveloperError;
    assert.equal(noType.code, 'leyyo.orm.missing-options');
    testMatch.like(noType.params, { kind: 'prisma', method: 'configure' });
    prismas.$testReset();
    const noClient = testTool.errorOf(() =>
      OrmPrisma.create().configure('postgres', OPTIONS).attach(),
    ) as DeveloperError;
    testMatch.like(noClient.params, { method: 'client' });
  });

  test('[orm-t127] refuses an unknown type, a repeated method and the adapter in .native(...)', () => {
    const unknown = testTool.errorOf(() =>
      OrmPrisma.create().configure('oracle' as 'postgres', OPTIONS),
    ) as DeveloperError;
    assert.equal(unknown.code, 'leyyo.orm.prisma.unknown-type');
    testMatch.like(unknown.params, {
      type: 'oracle',
      known: ['postgres', 'mysql', 'mssql', 'sqlite'],
    });
    const setup = OrmPrisma.create('again').configure('postgres', OPTIONS);
    assert.equal(
      testTool.codeOf(() => setup.configure('postgres', OPTIONS)),
      'leyyo.orm.repeated-option',
    );
    const adapter = testTool.errorOf(() =>
      OrmPrisma.create('adapter').native({ adapter: {} } as unknown as Record<string, unknown>),
    ) as DeveloperError;
    assert.equal(adapter.code, 'leyyo.orm.prisma.reserved-option');
  });

  test('[orm-t128] the connection is known only after bootstrap', () => {
    const item = OrmPrisma.create().configure('postgres', OPTIONS).client(PrismaClient).attach();
    assert.equal(
      testTool.codeOf(() => item.database),
      'leyyo.orm.not-resolved',
    );
    assert.equal(
      testTool.codeOf(() => item.native),
      'leyyo.orm.not-resolved',
    );
  });

  test('[orm-t129] a setup left without attach() and its options stops the start', async () => {
    OrmPrisma.create('lost');
    await assert.rejects(
      new OrmPrismaHost().resolve(),
      testMatch.error({
        code: 'leyyo.orm.missing-options',
      }),
    );
  });

  test('[orm-t130] @InjectPrisma reads the pool on every access', () => {
    @Injectable()
    class Notes {
      @InjectPrisma('notes')
      accessor db!: OrmPrisma<PrismaClient>;
    }
    const notes = new Notes();
    assert.equal(
      testTool.codeOf(() => notes.db),
      'leyyo.orm.not-found',
    );
    const item = OrmPrisma.create('notes')
      .configure('postgres', OPTIONS)
      .client(PrismaClient)
      .attach();
    assert.equal(notes.db, item);
  });
});

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('SQL_POSTGRES')['host'] !== undefined;

describe.skipIf(!isSet)('PostgreSQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-prisma',
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    kind: 'container',
  });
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

  test('[orm-t131] opens a connection of its own and closes it', async () => {
    const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
    const host = new OrmPrismaHost();
    await host.resolve();
    assert.equal(item.isOwned, true);
    testMatch.same(sqls.list(), []);
    assert.equal(await roundTrip(item.native, 'own'), 'own');
    const database = item.database;
    await host.close();
    await assert.rejects(database.ping());
  });

  test('[orm-t269] a shared connection nothing used yet is opened with the instance, so its first query runs', async () => {
    const database = SqlPostgres.create().configure(options).attach();
    try {
      const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
      await new OrmPrismaHost().resolve();
      assert.equal(item.isOwned, false);
      assert.equal(await roundTrip(item.native, 'first'), 'first');
    } finally {
      await database.close();
    }
  });

  test('[orm-t132] shares an attached connection with the same parameters and leaves it open', async () => {
    const database = SqlPostgres.create().configure(options).attach();
    await database.connect();
    try {
      const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
      const host = new OrmPrismaHost();
      await host.resolve();
      assert.equal(item.isOwned, false);
      assert.equal(item.database, database);
      assert.equal(await roundTrip(item.native, 'shared'), 'shared');
      await host.close();
      await assert.doesNotReject(database.ping());
    } finally {
      await database.close();
    }
  });

  /** A shared connection and a Prisma instance on it, with an empty table. */
  const sharedOf = async (): Promise<{
    database: SqlPostgres;
    item: OrmPrisma<PrismaClient>;
    idsOf: () => Promise<string[]>;
  }> => {
    const database = SqlPostgres.create().configure(options).attach();
    await database.connect();
    const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
    await new OrmPrismaHost().resolve();
    assert.equal(item.isOwned, false);
    await database.execute(
      'CREATE TABLE IF NOT EXISTS orm_prisma_note (id SERIAL PRIMARY KEY, title TEXT NOT NULL)',
    );
    await database.execute('DELETE FROM orm_prisma_note');
    const idsOf = async (): Promise<string[]> =>
      (
        await database.execute<{ title: string }>(
          'SELECT title FROM orm_prisma_note ORDER BY title',
        )
      ).rows.map((r) => r.title);
    return { database, item, idsOf };
  };

  test('[orm-t239] a transaction of the connection covers the writes of Prisma: committed with it, rolled back with it', async () => {
    const { database, item, idsOf } = await sharedOf();
    try {
      await assert.rejects(
        database.transaction(async () => {
          await database.execute("INSERT INTO orm_prisma_note (title) VALUES ('own')");
          await item.native.ormPrismaNote.create({ data: { title: 'prisma' } });
          // Prisma reads what the transaction wrote: it runs on its client.
          assert.equal(await item.native.ormPrismaNote.count(), 2);
          throw new Error('roll back');
        }),
        { message: /roll back/ },
      );
      testMatch.same(await idsOf(), []);
      await database.transaction(async () => {
        await database.execute("INSERT INTO orm_prisma_note (title) VALUES ('own')");
        await item.native.ormPrismaNote.create({ data: { title: 'prisma' } });
      });
      testMatch.same(await idsOf(), ['own', 'prisma']);
    } finally {
      await database.execute('DELETE FROM orm_prisma_note');
      await new OrmPrismaHost().close();
      await database.close();
    }
  });

  test('[orm-t240] a $transaction of Prisma inside it is a savepoint, and outside one it is its own', async () => {
    const { database, item, idsOf } = await sharedOf();
    try {
      await database.transaction(async () => {
        await item.native.ormPrismaNote.create({ data: { title: 'a-kept' } });
        await assert.rejects(
          item.native.$transaction(async (tx) => {
            await tx.ormPrismaNote.create({ data: { title: 'b-undone' } });
            throw new Error('inner');
          }),
          { message: /inner/ },
        );
        await item.native.$transaction(async (tx) => {
          await tx.ormPrismaNote.create({ data: { title: 'c-kept' } });
        });
      });
      testMatch.same(await idsOf(), ['a-kept', 'c-kept']);
      await item.native.$transaction(async (tx) => {
        await tx.ormPrismaNote.create({ data: { title: 'd-own' } });
      });
      await assert.rejects(
        item.native.$transaction(async (tx) => {
          await tx.ormPrismaNote.create({ data: { title: 'e-undone' } });
          throw new Error('own');
        }),
        { message: /own/ },
      );
      testMatch.same(await idsOf(), ['a-kept', 'c-kept', 'd-own']);
    } finally {
      await database.execute('DELETE FROM orm_prisma_note');
      await new OrmPrismaHost().close();
      await database.close();
    }
  });

  test('[orm-t133] opens its own connection when the parameters differ', async () => {
    const database = SqlPostgres.create('other')
      .configure({ ...options, pool: { max: 3 } })
      .attach();
    await database.connect();
    try {
      const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
      const host = new OrmPrismaHost();
      await host.resolve();
      assert.equal(item.isOwned, true);
      await host.close();
    } finally {
      await database.close();
    }
  });

  test('[orm-t134] measures the operations of the client, raw ones as raw', async () => {
    const recorder = metricsRecorder();
    const item = OrmPrisma.create().configure('postgres', options).client(PrismaClient).attach();
    const host = new OrmPrismaHost();
    await host.resolve();
    try {
      assert.equal(await roundTrip(item.native, 'measured'), 'measured');
      await assert.rejects(item.native.ormPrismaNote.create({ data: {} as never }));
    } finally {
      await host.close();
    }
    testMatch.same(recorder.counted(), [
      'prisma_operations_total connection=main,model=raw,operation=$executeRawUnsafe,result=ok',
      'prisma_operations_total connection=main,model=OrmPrismaNote,operation=create,result=ok',
      'prisma_operations_total connection=main,model=OrmPrismaNote,operation=findUnique,result=ok',
      'prisma_operations_total connection=main,model=OrmPrismaNote,operation=delete,result=ok',
      'prisma_operations_total connection=main,model=OrmPrismaNote,operation=create,result=error',
    ]);
  });

  test('[orm-t135] keeps the search index of a model current and answers lookups from it', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmPrisma.create()
      .configure('postgres', options)
      .client(PrismaClient)
      .listings({
        ormPrismaNote: { lookup: { name: 'title' }, search: { title: 'high' }, idType: 'number' },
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
      const found = await item.lookups('ormPrismaNote', { query: 'apples' });
      testMatch.same(found.items, [{ id: String(first.id), name: 'Buy apples' }]);
      await notes.update({ where: { id: second.id }, data: { title: 'Fix the bike' } });
      testMatch.same(
        (await item.lookups('ormPrismaNote', { query: 'bike' })).items.map((p) => p.id),
        [String(second.id)],
      );
      await notes.delete({ where: { id: second.id } });
      testMatch.same((await item.lookups('ormPrismaNote', { query: 'bike' })).items, []);
      const made = await notes.createManyAndReturn({ data: [{ title: 'Paint the fence' }] });
      testMatch.same((await item.search('ormPrismaNote', { query: 'fence' })).items, made);
      assert.equal((await item.lookups('ormPrismaNote')).pagination.total, 2);
      testMatch.same(await item.lookupsOf('ormPrismaNote', [String(first.id)]), [
        { id: String(first.id), name: 'Buy apples' },
      ]);
      assert.equal(await item.reindex('ormPrismaNote'), 2);
      assert.throws(() => item.listing('missing'), {
        message: /model missing of the Prisma instance "main" has no listing/,
      });
      await notes.deleteMany({});
    } finally {
      await host.close();
    }
  });

  test('[orm-t136] the index follows a commit, never a rollback, and its failure never fails the write', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmPrisma.create()
      .configure('postgres', options)
      .client(PrismaClient)
      .listings({
        ormPrismaNote: { lookup: { name: 'title' }, search: { title: 'high' }, idType: 'number' },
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
      await assert.rejects(
        item.native.$transaction(async (tx) => {
          await tx.ormPrismaNote.create({ data: { title: 'Rolled back' } });
          throw new Error('roll back');
        }),
        { message: /roll back/ },
      );
      assert.equal((await item.lookups('ormPrismaNote', { query: 'rolled' })).pagination.total, 0);
      // A row created in the transaction is read back and indexed once the transaction commits.
      const created = await item.native.$transaction(async (tx) => {
        const note = await tx.ormPrismaNote.create({ data: { title: 'Committed' } });
        await tx.ormPrismaNote.update({
          where: { id: note.id },
          data: { title: 'Committed twice' },
        });
        return note;
      });
      testMatch.same((await item.lookups('ormPrismaNote', { query: 'twice' })).items, [
        { id: String(created.id), name: 'Committed twice' },
      ]);
      vi.spyOn(engine, 'upsert').mockRejectedValue(new Error('engine down'));
      const down = await notes.create({ data: { title: 'While down' } });
      assert.notEqual(await notes.findUnique({ where: { id: down.id } }), null);
    } finally {
      vi.restoreAllMocks();
      await notes.deleteMany({});
      await host.close();
    }
  });
});

describe('metrics', () => {
  test('[orm-t137] counts and observes an operation once attached, once', () => {
    ormPrismaMetrics.executed('main', 'note', 'findUnique', 'ok', 0.1);
    const recorder = metricsRecorder();
    // A second metrics package is refused; the first one keeps measuring.
    assert.throws(() => testTool.infra());
    ormPrismaMetrics.executed('main', 'note', 'findUnique', 'error', 0.1);
    testMatch.same(recorder.counted(), [
      'prisma_operations_total connection=main,model=note,operation=findUnique,result=error',
    ]);
    testMatch.same(recorder.observed(), [
      'prisma_operation_duration_seconds connection=main,model=note,operation=findUnique',
    ]);
  });
});
