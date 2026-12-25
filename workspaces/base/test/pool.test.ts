import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, type DeveloperError, Logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  createOrmOpening,
  createOrmPool,
  OrmSetup,
  OrmUnavailableError,
  type OrmItem,
} from '@leyyo/orm';

/** An instance that records what the pool did with it. */
class Item implements OrmItem {
  readonly calls: string[] = [];
  constructor(readonly name: string) {}
  resolve(): Promise<void> {
    this.calls.push('resolve');
    return this.name === 'down' ? Promise.reject(new Error('refused')) : Promise.resolve();
  }
  close(): Promise<void> {
    this.calls.push('close');
    return this.name === 'broken' ? Promise.reject(new Error('close failed')) : Promise.resolve();
  }
}

/** The smallest setup of an adapter. */
class ItemSetup extends OrmSetup<Item> {
  private _value: string | undefined;
  constructor(
    readonly pool: ReturnType<typeof createOrmPool<Item>>,
    name?: string,
  ) {
    super(pool, name);
  }
  value(value: string): this {
    this.assertOpen();
    this.assertOnce(this._value, 'value');
    this._value = value;
    return this;
  }
  attach(): Item {
    this.assertGiven(this._value, 'value');
    return this.finish(() => new Item(this.name));
  }
}

afterEach(() => {
  connections.$testReset();
});

describe('pool', () => {
  test('[orm-t43] keeps the attached instances by name, main by default', () => {
    const pool = createOrmPool<Item>('item');
    const main = new ItemSetup(pool).value('x').attach();
    const reports = new ItemSetup(pool, 'reports').value('x').attach();
    assert.equal(pool.get(), main);
    assert.equal(pool.get('reports'), reports);
    assert.equal(pool.find('none'), undefined);
    testMatch.same(pool.list(), [main, reports]);
    assert.equal(pool.kind, 'item');
  });

  test('[orm-t44] get of a missing name throws not-found with the kind', () => {
    const error = testTool.errorOf(() => createOrmPool<Item>('item').get('none')) as DeveloperError;
    assert.equal(error.code, 'leyyo.orm.not-found');
    testMatch.like(error.params, { kind: 'item', name: 'none' });
  });

  test('[orm-t45] refuses a second instance of a name and a name that is not kebab-case', () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool).value('x').attach();
    assert.equal(
      testTool.codeOf(() => new ItemSetup(pool).value('x').attach()),
      'leyyo.orm.duplicate-name',
    );
    assert.equal(
      testTool.codeOf(() => new ItemSetup(pool, 'Bad_Name').value('x').attach()),
      'leyyo.orm.invalid-name',
    );
  });

  test('[orm-t290] the limit of an open reaches the instance: its signal aborts when the open is given up', async () => {
    config.load({ sources: [testTool.source({ CONNECTIONS_OPEN_TIMEOUT_MS: '50' })] });
    const signals: (AbortSignal | undefined)[] = [];
    class Slow extends Item {
      override resolve(signal?: AbortSignal): Promise<void> {
        signals.push(signal);
        return new Promise(() => undefined);
      }
    }
    const pool = createOrmPool<Item>('item');
    pool.$leyyo.add({}, new Slow('main'));
    try {
      await testTool.rejectionOf(pool.$leyyo.verify());
      assert.equal(signals[0]?.aborted, true);
    } finally {
      config.$testReset();
    }
  });

  test('[orm-t292] a step of an opening given up by its signal fails at once; what it still makes is dropped', async () => {
    const opening = createOrmOpening();
    const context = { kind: 'item', name: 'main' };
    const controller = new AbortController();
    const made = Promise.withResolvers<string>();
    const dropped: string[] = [];
    const drop = (late: string): Promise<void> => {
      dropped.push(late);
      return Promise.resolve();
    };
    const given = testTool.rejectionOf(
      opening.within(controller.signal, context, { run: () => made.promise, drop }),
    );
    controller.abort();
    const error = (await given) as OrmUnavailableError;
    assert.ok(error instanceof OrmUnavailableError);
    testMatch.like(error.params, { ...context, op: 'connect', reason: 'aborted' });
    made.resolve('client');
    await vi.waitFor(() => {
      testMatch.same(dropped, ['client']);
    });
    // One that starts after the abort runs nothing.
    const run = vi.fn(() => Promise.resolve('never'));
    await testTool.rejectionOf(opening.within(controller.signal, context, { run }));
    assert.equal(run.mock.calls.length, 0);
    const done = await opening.within(new AbortController().signal, context, {
      run: () => Promise.resolve('done'),
      drop,
    });
    assert.equal(done, 'done');
    testMatch.same(dropped, ['client']);
  });

  test('[orm-t276] a required instance with a connect opens within the open limit and does its longer work after it; an optional one does all in its open', async () => {
    /** An instance whose opening has a second, longer part, as TypeORM's migrations. */
    class Long extends Item {
      connect(): Promise<void> {
        this.calls.push('connect');
        return Promise.resolve();
      }
    }
    for (const isRequired of [true, false]) {
      const pool = createOrmPool<Item>(isRequired ? 'long' : 'long-spare');
      const setup = new ItemSetup(pool).value('x');
      const item = new Long('main');
      if (!isRequired) {
        setup.optional();
      }
      pool.$leyyo.add(setup, item);
      await pool.$leyyo.verify();
      testMatch.same(item.calls, isRequired ? ['connect', 'resolve'] : ['resolve']);
    }
  });

  test('[orm-t46] verify attaches a setup left without attach(), then resolves every instance', async () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool).value('x');
    await pool.$leyyo.verify();
    testMatch.same(
      pool.list().map((i) => i.calls),
      [['resolve']],
    );
  });

  test('[orm-t47] close closes every instance, also after one fails', async () => {
    const pool = createOrmPool<Item>('item');
    const broken = new ItemSetup(pool, 'broken').value('x').attach();
    const fine = new ItemSetup(pool, 'fine').value('x').attach();
    await pool.$leyyo.close();
    testMatch.same(broken.calls, ['close']);
    testMatch.same(fine.calls, ['close']);
  });

  test('[orm-t48] $testReset forgets instances and setups', async () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool).value('x').attach();
    new ItemSetup(pool, 'pending');
    pool.$testReset();
    testMatch.same(pool.list(), []);
    await assert.doesNotReject(pool.$leyyo.verify());
  });

  test('[orm-t49] verify opens every instance as a required connection of orm-<kind>; one that fails stops the start', async () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool, 'fine').value('x').attach();
    await pool.$leyyo.verify();
    const connection = connections.find('orm-item', 'fine');
    testMatch.like(connection, {
      area: 'orm-item',
      name: 'fine',
      isRequired: true,
      isUp: true,
      direction: 'outbound',
    });
    new ItemSetup(pool, 'down').value('x').attach();
    const error = await testTool.rejectionOf(pool.$leyyo.verify());
    assert.equal(error instanceof Error ? error.message : undefined, 'refused');
  });

  test('[orm-t50] an optional instance that cannot open lets the start go on and is down', async () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool, 'down').value('x').optional().attach();
    const fine = new ItemSetup(pool, 'fine').value('x').attach();
    try {
      await pool.$leyyo.verify();
      testMatch.same(fine.calls, ['resolve']);
      const connection = connections.find('orm-item', 'down');
      testMatch.like(connection, { isRequired: false, isUp: false });
      const error = testTool.errorOf(() => connection?.assertUp());
      assert.ok(error instanceof OrmUnavailableError);
      testMatch.like(error.params, { kind: 'item', name: 'down', op: 'down' });
    } finally {
      await pool.$leyyo.close();
    }
  });

  test('[orm-t51] close stops the tries and logs an instance that fails to close as a warning', async () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool, 'broken').value('x').attach();
    const stop = vi.spyOn(connections, 'stop');
    const warn = vi.fn<(message: string, reason: unknown, fields: object) => void>();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    try {
      await pool.$leyyo.close();
    } finally {
      vi.restoreAllMocks();
    }
    testMatch.same(stop.mock.calls, [['orm-item']]);
    assert.equal(warn.mock.calls.length, 1);
    const [message, reason, fields] = warn.mock.calls[0] ?? [];
    assert.equal(message, 'An ORM instance failed to close');
    assert.ok(reason instanceof Error);
    testMatch.same(fields, { kind: 'item', name: 'broken' });
  });

  test('[orm-t52] close waits for a hung instance at most its time limit, says so once, and still closes the others', async () => {
    const pool = createOrmPool<Item>('item');
    const hung = new ItemSetup(pool, 'hung').value('x').attach();
    const fine = new ItemSetup(pool, 'fine').value('x').attach();
    let fail: (e: unknown) => void = () => undefined;
    vi.spyOn(hung, 'close').mockReturnValue(
      new Promise<void>((_resolve, reject) => {
        fail = reject;
      }),
    );
    const warn = vi.fn<(message: string, ...args: unknown[]) => void>();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    try {
      const startedAt = performance.now();
      await pool.$leyyo.close(50);
      assert.ok(performance.now() - startedAt < 1_000);
      testMatch.same(fine.calls, ['close']);
      testMatch.same(warn.mock.calls, [
        [
          'An ORM instance did not close in time; it goes on closing in the background',
          { kind: 'item', name: 'hung', timeoutMs: 50 },
        ],
      ]);
      // A late failure is logged, never an unhandled rejection.
      fail(new Error('late close failed'));
      await testTool.settle(20);
      assert.equal(warn.mock.calls.length, 2);
      assert.equal(warn.mock.calls[1]?.[0], 'An ORM instance failed to close');
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('setup', () => {
  test('[orm-t53] a setup method is called once', () => {
    const setup = new ItemSetup(createOrmPool<Item>('item')).value('x');
    const error = testTool.errorOf(() => setup.value('y')) as DeveloperError;
    assert.equal(error.code, 'leyyo.orm.repeated-option');
    testMatch.like(error.params, { kind: 'item', method: 'value' });
  });

  test('[orm-t54] attach needs the required options', () => {
    const error = testTool.errorOf(() =>
      new ItemSetup(createOrmPool<Item>('item')).attach(),
    ) as DeveloperError;
    assert.equal(error.code, 'leyyo.orm.missing-options');
    testMatch.like(error.params, { method: 'value' });
  });

  test('[orm-t55] a setup is attached once and refuses changes afterwards', () => {
    const setup = new ItemSetup(createOrmPool<Item>('item')).value('x');
    setup.attach();
    assert.equal(
      testTool.codeOf(() => setup.attach()),
      'leyyo.orm.attached',
    );
    assert.equal(
      testTool.codeOf(() => setup.value('y')),
      'leyyo.orm.attached',
    );
  });

  test('[orm-t56] optional() marks the instance optional, once, and only before attach', () => {
    const pool = createOrmPool<Item>('item');
    const setup = new ItemSetup(pool, 'opt').value('x').optional();
    assert.equal(connections.isOptional('orm-item', 'opt'), true);
    assert.equal(connections.isOptional('orm-item', 'main'), false);
    assert.equal(
      testTool.codeOf(() => setup.optional()),
      'leyyo.orm.repeated-option',
    );
    setup.attach();
    assert.equal(
      testTool.codeOf(() => setup.optional()),
      'leyyo.orm.attached',
    );
  });
});

describe('opening', () => {
  test('[orm-t57] a second run while one runs joins it; the work runs once', async () => {
    const opening = createOrmOpening();
    let opened = 0;
    let finish: () => void = () => undefined;
    const open = (): Promise<void> => {
      opened += 1;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    };
    const first = opening.run(open);
    const second = opening.run(open);
    finish();
    await Promise.all([first, second]);
    assert.equal(opened, 1);
  });

  test('[orm-t58] a failed run is forgotten: every joined caller gets its error, the next run tries again', async () => {
    const opening = createOrmOpening();
    let opened = 0;
    const refused = (): Promise<void> => {
      opened += 1;
      return Promise.reject(new Error('refused'));
    };
    const results = await Promise.allSettled([opening.run(refused), opening.run(refused)]);
    testMatch.same(
      results.map((r) => r.status),
      ['rejected', 'rejected'],
    );
    await opening.run(() => Promise.resolve());
    assert.equal(opened, 1);
    await opening.settled();
  });

  test('[orm-t59] settled waits for a running opening, also a failing one, and never rejects', async () => {
    const opening = createOrmOpening();
    const order: string[] = [];
    let fail: (e: unknown) => void = () => undefined;
    const running = opening.run(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const settled = opening.settled().then(() => order.push('settled'));
    await testTool.settle(10);
    order.push('failing');
    fail(new Error('refused'));
    await settled;
    await assert.rejects(running, /refused/);
    testMatch.same(order, ['failing', 'settled']);
  });
});
