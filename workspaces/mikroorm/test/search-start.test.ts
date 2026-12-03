import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { mikroorms, OrmMikroormHost } from '@leyyo/orm-mikroorm';
import { SearchHost, SearchMemory, searches } from '@leyyo/search';

afterEach(() => {
  vi.restoreAllMocks();
  mikroorms.$testReset();
  searches.$testReset();
});

describe('the search engine at start', () => {
  test('[orm-t216] the adapter host starts after SearchHost and stops before it, also when it is listed before SearchHost', async () => {
    const steps: string[] = [];
    const pool = mikroorms.$leyyo;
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
      classes: [OrmMikroormHost, SearchHost],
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
