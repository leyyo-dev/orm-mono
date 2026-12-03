import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { sequelizes, OrmSequelizeHost } from '@leyyo/orm-sequelize';
import { SearchHost, SearchMemory, searches } from '@leyyo/search';

afterEach(() => {
  vi.restoreAllMocks();
  sequelizes.$testReset();
  searches.$testReset();
});

describe('the search engine at start', () => {
  test('[orm-t219] the adapter host starts after SearchHost and stops before it, also when it is listed before SearchHost', async () => {
    const steps: string[] = [];
    const pool = sequelizes.$leyyo;
    const verify = pool.verify.bind(pool);
    vi.spyOn(pool, 'verify').mockImplementation(async () => {
      // The engine left without `.attach()` is attached and opened by now.
      steps.push(`adapter (engine ${searches.find()?.isConnected === true ? 'open' : 'missing'})`);
      await verify();
    });
    const close = pool.close.bind(pool);
    vi.spyOn(pool, 'close').mockImplementation(async (timeoutMs) => {
      steps.push('adapter closed');
      await close(timeoutMs);
    });
    const app = await testKit.app({
      classes: [OrmSequelizeHost, SearchHost],
      setup: () => {
        SearchMemory.create().configure({});
      },
    });
    const engine = searches.get();
    const closeEngine = engine.close.bind(engine);
    vi.spyOn(engine, 'close').mockImplementation(async () => {
      steps.push('engine closed');
      await closeEngine();
    });
    await app.stop();
    testMatch.same(steps, ['adapter (engine open)', 'adapter closed', 'engine closed']);
    assert.equal(engine.isConnected, false);
  });
});
