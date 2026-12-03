import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { mongooses, OrmMongooseHost } from '@leyyo/orm-mongoose';
import { SearchHost, SearchMemory, searches } from '@leyyo/search';

afterEach(() => {
  vi.restoreAllMocks();
  mongooses.$testReset();
  searches.$testReset();
});

describe('the search engine at start', () => {
  test('[orm-t217] the adapter host starts after SearchHost and stops before it, also when it is listed before SearchHost', async () => {
    const steps: string[] = [];
    const pool = mongooses.$leyyo;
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
      classes: [OrmMongooseHost, SearchHost],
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
