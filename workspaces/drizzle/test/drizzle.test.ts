import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { config, envSource, Injectable, type DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  drizzle,
  drizzles,
  InjectDrizzle,
  OrmDrizzle,
  OrmDrizzleHost,
  pg,
  sqlite,
} from '@leyyo/orm-drizzle';
import { SearchMemory, searches } from '@leyyo/search';
import { sqls } from '@leyyo/sql';
import * as leyyoSql from '@leyyo/sql';
import { ormErrorMapper } from '@leyyo/orm';

import { SqlPostgres, SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';
import { SqlSqlite } from '@leyyo/sql-sqlite';

const notes = pg.pgTable('orm_drizzle_note', {
  id: pg.serial().primaryKey(),
  title: pg.text().notNull(),
  body: pg.text(),
  stars: pg.integer().notNull().default(0),
});

const schema = { notes };

const OPTIONS: SqlPostgresOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

afterEach(() => {
  drizzles.$testReset();
  sqls.$testReset();
  searches.$testReset();
});

describe('[2.1] setup', () => {
  it('[2.1.1] needs .configure(...) and .schema(...), and is read through the pool', () => {
    expect(
      (testTool.errorOf(() => OrmDrizzle.create().schema(schema).attach()) as DeveloperError)
        .params,
    ).toMatchObject({
      method: 'configure',
    });
    drizzles.$testReset();
    expect(
      (
        testTool.errorOf(() =>
          OrmDrizzle.create().configure('postgres', OPTIONS).attach(),
        ) as DeveloperError
      ).params,
    ).toMatchObject({
      method: 'schema',
    });
    drizzles.$testReset();
    const item = OrmDrizzle.create().configure('postgres', OPTIONS).schema(schema).attach();
    expect(drizzles.get()).toBe(item);
    expect(testTool.codeOf(() => item.native)).toBe('leyyo.orm.not-resolved');
  });

  it('[2.1.2] @InjectDrizzle reads the pool on every access', () => {
    @Injectable()
    class Notes {
      @InjectDrizzle('notes') accessor db!: OrmDrizzle<typeof schema>;
    }
    const injected = new Notes();
    expect(testTool.codeOf(() => injected.db)).toBe('leyyo.orm.not-found');
    const item = OrmDrizzle.create('notes').configure('postgres', OPTIONS).schema(schema).attach();
    expect(injected.db).toBe(item);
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

  it('[2.2.1] shares an attached pool, queries with the schema and indexes what it is told', async () => {
    const database = SqlPostgres.create().configure(options).attach();
    await database.connect();
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    try {
      const item = OrmDrizzle.create()
        .configure('postgres', options)
        .schema(schema)
        .listings({
          notes: {
            pair: { name: 'title' },
            search: { title: 'high' },
            low: ['body'],
            idType: 'number',
          },
        })
        .search()
        .attach();
      const host = new OrmDrizzleHost();
      await host.resolve();
      expect(item.isOwned).toBe(false);
      expect(item.database).toBe(database);
      const db = item.native;
      await db.execute(
        'CREATE TABLE IF NOT EXISTS orm_drizzle_note (id SERIAL PRIMARY KEY, title TEXT NOT NULL, body TEXT, stars INTEGER NOT NULL DEFAULT 0)',
      );
      await db.delete(notes);
      const made = await db
        .insert(notes)
        .values([{ title: 'Buy apples', body: 'green ones' }, { title: 'Fix the car' }])
        .returning();
      await item.written('notes', made);
      const [apples, car] = made;
      expect((await item.pairs('notes', { query: 'apples' })).items).toEqual([
        { id: String(apples?.id), name: 'Buy apples' },
      ]);
      expect((await item.search('notes', { query: 'green' })).items.map((n) => n['id'])).toEqual([
        apples?.id,
      ]);
      expect((await item.pairs('notes', { query: 'green' })).items).toEqual([]);
      const read = await db.query.notes.findFirst({ where: drizzle.eq(notes.id, car?.id ?? 0) });
      expect(read?.title).toBe('Fix the car');
      await db.delete(notes).where(drizzle.eq(notes.id, car?.id ?? 0));
      await item.removed('notes', [car?.id ?? 0]);
      expect((await item.pairs('notes')).pagination.total).toBe(1);
      expect(await item.reindex('notes')).toBe(1);
      await db.delete(notes);
      await host.close();
      await expect(database.ping()).resolves.toBeUndefined();
    } finally {
      await database.close();
    }
  });

  it('[2.2.2] opens a connection of its own and closes it', async () => {
    const item = OrmDrizzle.create().configure('postgres', options).schema(schema).attach();
    const host = new OrmDrizzleHost();
    await host.resolve();
    expect(item.isOwned).toBe(true);
    const result = await item.native.execute('SELECT 1 AS one');
    expect(result.rows).toEqual([{ one: 1 }]);
    const database = item.database;
    await host.close();
    await expect(database.ping()).rejects.toBeDefined();
  });
});

const memos = sqlite.sqliteTable('orm_drizzle_memo', {
  id: sqlite.integer().primaryKey(),
  title: sqlite.text().notNull(),
});

/** Lets the other waiting work run. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

/** A Drizzle instance on an in-memory SQLite database of its own, with the memo table. */
async function memoDatabase(): Promise<OrmDrizzle<{ memos: typeof memos }, 'sqlite'>> {
  const item = OrmDrizzle.create()
    .configure('sqlite', { file: ':memory:' })
    .schema({ memos })
    .attach();
  await new OrmDrizzleHost().resolve();
  await item.native.run(
    drizzle.sql.raw('CREATE TABLE orm_drizzle_memo (id INTEGER PRIMARY KEY, title TEXT NOT NULL)'),
  );
  return item;
}

describe('[2.3] SQLite', () => {
  it('[2.3.1] a rolled-back transaction never takes another write of the connection with it', async () => {
    const item = await memoDatabase();
    const db = item.native;
    try {
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const done = db.transaction(async (tx) => {
        await tx.insert(memos).values({ id: 1, title: 'tx' });
        await gate;
        throw new Error('roll back');
      });
      await tick();
      // Another request writes while the transaction is open: it waits for the transaction.
      const other = db.insert(memos).values({ id: 2, title: 'other' }).run();
      await tick();
      open();
      await expect(done).rejects.toThrow('roll back');
      await other;
      const rows = await db.select().from(memos);
      expect(rows.map((r) => r.id)).toEqual([2]);
    } finally {
      await item.close();
    }
  });

  it('[2.3.2] two concurrent transactions both commit, one after the other', async () => {
    const item = await memoDatabase();
    const db = item.native;
    try {
      const write = (id: number) =>
        db.transaction(async (tx) => {
          await tx.insert(memos).values({ id, title: `t${String(id)}` });
          await tick();
          await tx
            .update(memos)
            .set({ title: `u${String(id)}` })
            .where(drizzle.eq(memos.id, id));
        });
      await Promise.all([write(1), write(2)]);
      const rows = await db.select().from(memos).orderBy(memos.id);
      expect(rows).toEqual([
        { id: 1, title: 'u1' },
        { id: 2, title: 'u2' },
      ]);
    } finally {
      await item.close();
    }
  });

  it('[2.3.3] the statements of the work and a nested transaction run on the held connection', async () => {
    const item = await memoDatabase();
    const db = item.native;
    try {
      await db.transaction(async (tx) => {
        await tx.insert(memos).values({ id: 1, title: 'outer' });
        await expect(
          tx.transaction(async (inner) => {
            await inner.insert(memos).values({ id: 2, title: 'inner' });
            throw new Error('roll back the savepoint');
          }),
        ).rejects.toThrow('roll back the savepoint');
        expect(await tx.select().from(memos)).toEqual([{ id: 1, title: 'outer' }]);
      });
      expect(await db.select().from(memos)).toEqual([{ id: 1, title: 'outer' }]);
    } finally {
      await item.close();
    }
  });

  it('[2.3.4] shares the driver queue of an attached connection when the driver has one', async () => {
    const database = SqlSqlite.create().configure({ file: ':memory:' }).attach();
    await database.connect();
    try {
      const item = await memoDatabase();
      expect(item.isOwned).toBe(false);
      expect(await item.native.select().from(memos)).toEqual([]);
    } finally {
      await database.close();
    }
  });
});

describe('[2.4] database errors', () => {
  it('[2.4.1] a taken key maps to the duplicate class of @leyyo/sql, not DrizzleQueryError', async () => {
    const duplicate = ormErrorMapper.sqlClassesOf(leyyoSql).duplicate;
    const item = await memoDatabase();
    try {
      await item.native.insert(memos).values({ id: 1, title: 'once' });
      const error: unknown = await item.native
        .insert(memos)
        .values({ id: 1, title: 'again' })
        .run()
        .catch((e: unknown) => e);
      expect(item.mapError(error)).toBeInstanceOf(duplicate);
    } finally {
      await item.close();
    }
  });
});
