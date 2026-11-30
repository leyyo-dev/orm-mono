import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { drizzles, OrmDrizzle, OrmDrizzleHost, sqlite } from '@leyyo/orm-drizzle';
import { SearchHost, SearchMemory, searches } from '@leyyo/search';
import { sqls } from '@leyyo/sql';

const memos = sqlite.sqliteTable('orm_drizzle_search_memo', {
  id: sqlite.integer().primaryKey(),
  title: sqlite.text().notNull(),
});

afterEach(() => {
  vi.restoreAllMocks();
  drizzles.$testReset();
  sqls.$testReset();
  searches.$testReset();
});

/**
 * The application of the lookups example: a memory engine opened on its first call and a Drizzle
 * instance on SQLite indexed in it, both left without `.attach()` and nothing opened by hand; the
 * classes are listed with the adapter's host first.
 */
async function startApp(): Promise<Awaited<ReturnType<typeof testKit.app>>> {
  const app = await testKit.app({
    classes: [OrmDrizzleHost, SearchHost],
    setup: () => {
      SearchMemory.create().configure({ eager: false });
      OrmDrizzle.create()
        .configure('sqlite', { file: ':memory:' })
        .schema({ memos })
        .listings({
          memos: { lookup: { name: 'title' }, search: { title: 'high' }, idType: 'number' },
        })
        .search();
    },
  });
  onTestFinished(() => app.stop());
  return app;
}

describe('the search engine at start', () => {
  test('[orm-t200] the adapter host starts after SearchHost, so its index needs no engine opened by hand, also when it is listed before SearchHost', async () => {
    await startApp();
    const item = drizzles.get();
    const engine = searches.get();
    assert.equal(engine.isConnected, true);
    await item.database.execute(
      'CREATE TABLE orm_drizzle_search_memo (id INTEGER PRIMARY KEY, title TEXT NOT NULL)',
    );
    const made = [
      { id: 1, title: 'Buy apples' },
      { id: 2, title: 'Fix the car' },
    ];
    await item.database.execute(
      "INSERT INTO orm_drizzle_search_memo (id, title) VALUES (1, 'Buy apples'), (2, 'Fix the car')",
    );
    await item.written('memos', made);
    testMatch.same((await item.lookups('memos', { query: 'apples' })).items, [
      { id: '1', name: 'Buy apples' },
    ]);
  });

  test('[orm-t201] at shutdown the adapter host closes before SearchHost closes the engines', async () => {
    const app = await startApp();
    const closed: string[] = [];
    const engine = searches.get();
    const closeEngine = engine.close.bind(engine);
    vi.spyOn(engine, 'close').mockImplementation(async () => {
      closed.push('engine');
      await closeEngine();
    });
    const pool = drizzles.$leyyo;
    const closeAdapter = pool.close.bind(pool);
    vi.spyOn(pool, 'close').mockImplementation(async (timeoutMs) => {
      closed.push('adapter');
      await closeAdapter(timeoutMs);
    });
    await app.stop();
    testMatch.same(closed, ['adapter', 'engine']);
  });
});
