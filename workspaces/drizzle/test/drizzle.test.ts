import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, envSource, Injectable, type DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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
import { sqls, Transactional } from '@leyyo/sql';
import * as leyyoSql from '@leyyo/sql';
import { ormErrorMapper } from '@leyyo/orm';

import { SqlPostgres, SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';
import { SqlSqlite } from '@leyyo/sql-sqlite';
import { vitestKit } from '@leyyo/test/vitest';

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

describe('setup', () => {
  test('[orm-t68] needs .configure(...) and .schema(...), and is read through the pool', () => {
    testMatch.like(
      (testTool.errorOf(() => OrmDrizzle.create().schema(schema).attach()) as DeveloperError)
        .params,
      {
        method: 'configure',
      },
    );
    drizzles.$testReset();
    testMatch.like(
      (
        testTool.errorOf(() =>
          OrmDrizzle.create().configure('postgres', OPTIONS).attach(),
        ) as DeveloperError
      ).params,
      {
        method: 'schema',
      },
    );
    drizzles.$testReset();
    const item = OrmDrizzle.create().configure('postgres', OPTIONS).schema(schema).attach();
    assert.equal(drizzles.get(), item);
    assert.equal(
      testTool.codeOf(() => item.native),
      'leyyo.orm.not-resolved',
    );
  });

  test('[orm-t69] @InjectDrizzle reads the pool on every access', () => {
    @Injectable()
    class Notes {
      @InjectDrizzle('notes')
      accessor db!: OrmDrizzle<typeof schema>;
    }
    const injected = new Notes();
    assert.equal(
      testTool.codeOf(() => injected.db),
      'leyyo.orm.not-found',
    );
    const item = OrmDrizzle.create('notes').configure('postgres', OPTIONS).schema(schema).attach();
    assert.equal(injected.db, item);
  });
});

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('SQL_POSTGRES')['host'] !== undefined;

describe.skipIf(!isSet)('PostgreSQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-drizzle',
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    kind: 'container',
  });
  let options: SqlPostgresOptions;

  beforeAll(() => {
    config.load({ sources: [envSource()] });
    options = config.get(SqlPostgresConfig);
  });

  test('[orm-t70] shares an attached pool, queries with the schema and indexes what it is told', async () => {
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
            lookup: { name: 'title' },
            search: { title: 'high' },
            low: ['body'],
            idType: 'number',
          },
        })
        .search()
        .attach();
      const host = new OrmDrizzleHost();
      await host.resolve();
      assert.equal(item.isOwned, false);
      assert.equal(item.database, database);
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
      testMatch.same((await item.lookups('notes', { query: 'apples' })).items, [
        { id: String(apples?.id), name: 'Buy apples' },
      ]);
      testMatch.same(
        (await item.search('notes', { query: 'green' })).items.map((n) => n['id']),
        [apples?.id],
      );
      testMatch.same((await item.lookups('notes', { query: 'green' })).items, []);
      const read = await db.query.notes.findFirst({ where: drizzle.eq(notes.id, car?.id ?? 0) });
      assert.equal(read?.title, 'Fix the car');
      await db.delete(notes).where(drizzle.eq(notes.id, car?.id ?? 0));
      await item.removed('notes', [car?.id ?? 0]);
      assert.equal((await item.lookups('notes')).pagination.total, 1);
      assert.equal(await item.reindex('notes'), 1);
      await db.delete(notes);
      await host.close();
      await assert.doesNotReject(database.ping());
    } finally {
      await database.close();
    }
  });

  test('[orm-t71] opens a connection of its own and closes it', async () => {
    const item = OrmDrizzle.create().configure('postgres', options).schema(schema).attach();
    const host = new OrmDrizzleHost();
    await host.resolve();
    assert.equal(item.isOwned, true);
    const result = await item.native.execute('SELECT 1 AS one');
    testMatch.same(result.rows, [{ one: 1 }]);
    const database = item.database;
    await host.close();
    await assert.rejects(database.ping());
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

describe('SQLite', () => {
  test('[orm-t72] a rolled-back transaction never takes another write of the connection with it', async () => {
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
      await assert.rejects(done, { message: /roll back/ });
      await other;
      const rows = await db.select().from(memos);
      testMatch.same(
        rows.map((r) => r.id),
        [2],
      );
    } finally {
      await item.close();
    }
  });

  test('[orm-t73] two concurrent transactions both commit, one after the other', async () => {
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
      testMatch.same(rows, [
        { id: 1, title: 'u1' },
        { id: 2, title: 'u2' },
      ]);
    } finally {
      await item.close();
    }
  });

  test('[orm-t74] the statements of the work and a nested transaction run on the held connection', async () => {
    const item = await memoDatabase();
    const db = item.native;
    try {
      await db.transaction(async (tx) => {
        await tx.insert(memos).values({ id: 1, title: 'outer' });
        await assert.rejects(
          tx.transaction(async (inner) => {
            await inner.insert(memos).values({ id: 2, title: 'inner' });
            throw new Error('roll back the savepoint');
          }),
          { message: /roll back the savepoint/ },
        );
        testMatch.same(await tx.select().from(memos), [{ id: 1, title: 'outer' }]);
      });
      testMatch.same(await db.select().from(memos), [{ id: 1, title: 'outer' }]);
    } finally {
      await item.close();
    }
  });

  test('[orm-t214] a statement of the leyyo connection inside the work waits for the transaction', async () => {
    const item = await memoDatabase();
    const db = item.native;
    try {
      let outside: Promise<unknown> | undefined;
      let isDone = false;
      await db.transaction(async (tx) => {
        await tx.insert(memos).values({ id: 1, title: 'tx' });
        outside = item.database.execute('SELECT 1 AS one').then(() => {
          isDone = true;
        });
        await tick();
        await tick();
        // Awaited here, it would never end: it waits for the transaction, which waits for it.
        assert.equal(isDone, false);
      });
      await outside;
      assert.equal(isDone, true);
    } finally {
      await item.close();
    }
  });

  test('[orm-t215] the adapter makes no table of its schema', async () => {
    const item = OrmDrizzle.create()
      .configure('sqlite', { file: ':memory:' })
      .schema({ memos })
      .attach();
    await new OrmDrizzleHost().resolve();
    try {
      const tables = await item.native.all(
        drizzle.sql.raw("SELECT name FROM sqlite_master WHERE type = 'table'"),
      );
      testMatch.same(tables, []);
    } finally {
      await item.close();
    }
  });

  test('[orm-t75] shares the driver queue of an attached connection when the driver has one', async () => {
    const database = SqlSqlite.create().configure({ file: ':memory:' }).attach();
    await database.connect();
    try {
      const item = await memoDatabase();
      assert.equal(item.isOwned, false);
      testMatch.same(await item.native.select().from(memos), []);
    } finally {
      await database.close();
    }
  });

  test('[orm-t76] a second resolve while one runs opens one connection; a close during it closes that one', async () => {
    const connect = vi.spyOn(SqlSqlite.prototype, 'connect');
    const close = vi.spyOn(SqlSqlite.prototype, 'close');
    try {
      const item = OrmDrizzle.create()
        .configure('sqlite', { file: ':memory:' })
        .schema({ memos })
        .attach();
      await Promise.all([item.resolve(), item.resolve(), item.close()]);
      assert.equal(connect.mock.calls.length, 1);
      assert.equal(close.mock.calls.length, 1);
      assert.equal(
        testTool.codeOf(() => item.database),
        'leyyo.orm.not-resolved',
      );
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('SQLite in a transaction of the leyyo connection', () => {
  /** The attached connection `main` and a Drizzle instance sharing it, with the memo table. */
  async function shared(): Promise<{
    database: SqlSqlite;
    item: OrmDrizzle<{ memos: typeof memos }, 'sqlite'>;
  }> {
    const database = SqlSqlite.create().configure({ file: ':memory:' }).attach();
    await database.connect();
    const item = await memoDatabase();
    assert.equal(item.isOwned, false);
    return { database, item };
  }

  test('[orm-t225] a method with @Transactional covers the writes of Drizzle: committed with it, rolled back with it', async () => {
    const { database, item } = await shared();
    const db = item.native;
    class Memos {
      @Transactional()
      async write(id: number, shouldFail: boolean): Promise<void> {
        await database.execute('INSERT INTO orm_drizzle_memo (id, title) VALUES (?, ?)', [
          id,
          'leyyo',
        ]);
        await db.insert(memos).values({ id: id + 1, title: 'drizzle' });
        // Drizzle reads its own write and the connection's, inside the transaction.
        testMatch.same(
          (await db.select().from(memos).orderBy(memos.id)).map((r) => r.id).slice(-2),
          [id, id + 1],
        );
        if (shouldFail) {
          throw new leyyoSql.SqlRaisedError('stop');
        }
      }
    }
    try {
      await new Memos().write(1, false);
      await assert.rejects(new Memos().write(3, true), leyyoSql.SqlRaisedError);
      testMatch.same(
        (await db.select().from(memos).orderBy(memos.id)).map((r) => r.id),
        [1, 2],
      );
    } finally {
      await database.close();
    }
  });

  test('[orm-t226] a Drizzle transaction inside it runs after a savepoint: a throw or tx.rollback() undoes only its own writes', async () => {
    const { database, item } = await shared();
    const db = item.native;
    try {
      await database.transaction(async () => {
        await db.insert(memos).values({ id: 1, title: 'outer' });
        await assert.rejects(
          db.transaction(async (tx) => {
            await tx.insert(memos).values({ id: 2, title: 'thrown' });
            throw new Error('roll back the savepoint');
          }),
          { message: /roll back the savepoint/ },
        );
        await assert.rejects(
          db.transaction(async (tx) => {
            await tx.insert(memos).values({ id: 3, title: 'rolled back' });
            tx.rollback();
          }),
          drizzle.TransactionRollbackError,
        );
        await db.transaction(async (tx) => {
          await tx.insert(memos).values({ id: 4, title: 'kept' });
          // A transaction of the work's tx is a savepoint of the same transaction too.
          await tx.transaction(async (inner) => {
            await inner.insert(memos).values({ id: 5, title: 'kept too' });
          });
        });
      });
      testMatch.same(
        (await db.select().from(memos).orderBy(memos.id)).map((r) => r.id),
        [1, 4, 5],
      );
    } finally {
      await database.close();
    }
  });

  test('[orm-t227] a Drizzle statement of another call waits for the transaction and stays when it is rolled back', async () => {
    const { database, item } = await shared();
    const db = item.native;
    try {
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const done = database.transaction(async () => {
        await db.insert(memos).values({ id: 1, title: 'tx' });
        await gate;
        throw new leyyoSql.SqlRaisedError('stop');
      });
      await tick();
      // Another request writes while the transaction is open: it is not in it, and waits.
      let isWritten = false;
      const other = db
        .insert(memos)
        .values({ id: 2, title: 'other' })
        .run()
        .then(() => {
          isWritten = true;
        });
      await tick();
      await tick();
      assert.equal(isWritten, false);
      open();
      await assert.rejects(done, leyyoSql.SqlRaisedError);
      await other;
      testMatch.same(
        (await db.select().from(memos)).map((r) => r.id),
        [2],
      );
    } finally {
      await database.close();
    }
  });
});

describe('database errors', () => {
  test('[orm-t77] a taken key maps to the duplicate class of @leyyo/sql, not DrizzleQueryError', async () => {
    const duplicate = ormErrorMapper.sqlClassesOf(leyyoSql).duplicate;
    const item = await memoDatabase();
    try {
      await item.native.insert(memos).values({ id: 1, title: 'once' });
      const error: unknown = await item.native
        .insert(memos)
        .values({ id: 1, title: 'again' })
        .run()
        .catch((e: unknown) => e);
      // The classes of the mapper are typed by their `from` only; they are classes all the same.
      assert.ok(
        item.mapError(error) instanceof
          (duplicate as unknown as abstract new (...args: never[]) => object),
      );
      // The message has the params of its class, no placeholder left.
      const { message } = item.mapError(error) as Error;
      assert.ok(!message.includes('{{'), message);
    } finally {
      await item.close();
    }
  });
});
