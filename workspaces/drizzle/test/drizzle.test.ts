import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { config, envSource, Injectable, type DeveloperError } from '@leyyo/core';
import {
  drizzle,
  drizzles,
  InjectDrizzle,
  OrmDrizzle,
  OrmDrizzleHost,
  pg,
} from '@leyyo/orm-drizzle';
import { SearchMemory, searches } from '@leyyo/search';
import { sqls } from '@leyyo/sql';
import { SqlPostgres, SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';

const notes = pg.pgTable('orm_drizzle_note', {
  id: pg.serial().primaryKey(),
  title: pg.text().notNull(),
  body: pg.text(),
  stars: pg.integer().notNull().default(0),
});

const schema = { notes };

/** The error a function throws. */
const errorOf = (fn: () => unknown): DeveloperError => {
  try {
    fn();
  } catch (e) {
    return e as DeveloperError;
  }
  throw new Error('no error');
};

const OPTIONS: SqlPostgresOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

afterEach(() => {
  drizzles.$testReset();
  sqls.$testReset();
  searches.$testReset();
});

describe('[2.1] setup', () => {
  it('[2.1.1] needs .configure(...) and .schema(...), and is read through the pool', () => {
    expect(errorOf(() => OrmDrizzle.create().schema(schema).attach()).params).toMatchObject({
      method: 'configure',
    });
    drizzles.$testReset();
    expect(
      errorOf(() => OrmDrizzle.create().configure('postgres', OPTIONS).attach()).params,
    ).toMatchObject({
      method: 'schema',
    });
    drizzles.$testReset();
    const item = OrmDrizzle.create().configure('postgres', OPTIONS).schema(schema).attach();
    expect(drizzles.get()).toBe(item);
    expect(errorOf(() => item.native).code).toBe('leyyo.orm.not-resolved');
  });

  it('[2.1.2] @InjectDrizzle reads the pool on every access', () => {
    @Injectable()
    class Notes {
      @InjectDrizzle('notes') accessor db!: OrmDrizzle<typeof schema>;
    }
    const injected = new Notes();
    expect(errorOf(() => injected.db).code).toBe('leyyo.orm.not-found');
    const item = OrmDrizzle.create('notes').configure('postgres', OPTIONS).schema(schema).attach();
    expect(injected.db).toBe(item);
  });
});

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys of
// its config; skipped otherwise.
const isSet = process.env['SQL_POSTGRES_HOST'] !== undefined;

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
