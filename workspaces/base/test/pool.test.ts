import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import type { DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { createOrmPool, OrmSetup, type OrmItem } from '@leyyo/orm';

/** An instance that records what the pool did with it. */
class Item implements OrmItem {
  readonly calls: string[] = [];
  constructor(readonly name: string) {}
  resolve(): Promise<void> {
    this.calls.push('resolve');
    return Promise.resolve();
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

describe('[2.1] pool', () => {
  test('[2.1.1] keeps the attached instances by name, main by default', () => {
    const pool = createOrmPool<Item>('item');
    const main = new ItemSetup(pool).value('x').attach();
    const reports = new ItemSetup(pool, 'reports').value('x').attach();
    assert.equal(pool.get(), main);
    assert.equal(pool.get('reports'), reports);
    assert.equal(pool.find('none'), undefined);
    testMatch.same(pool.list(), [main, reports]);
    assert.equal(pool.kind, 'item');
  });

  test('[2.1.2] get of a missing name throws not-found with the kind', () => {
    const error = testTool.errorOf(() => createOrmPool<Item>('item').get('none')) as DeveloperError;
    assert.equal(error.code, 'leyyo.orm.not-found');
    testMatch.like(error.params, { kind: 'item', name: 'none' });
  });

  test('[2.1.3] refuses a second instance of a name and a name that is not kebab-case', () => {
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

  test('[2.1.4] verify attaches a setup left without attach(), then resolves every instance', async () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool).value('x');
    await pool.$leyyo.verify();
    testMatch.same(
      pool.list().map((i) => i.calls),
      [['resolve']],
    );
  });

  test('[2.1.5] close closes every instance, also after one fails', async () => {
    const pool = createOrmPool<Item>('item');
    const broken = new ItemSetup(pool, 'broken').value('x').attach();
    const fine = new ItemSetup(pool, 'fine').value('x').attach();
    await pool.$leyyo.close();
    testMatch.same(broken.calls, ['close']);
    testMatch.same(fine.calls, ['close']);
  });

  test('[2.1.6] $testReset forgets instances and setups', async () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool).value('x').attach();
    new ItemSetup(pool, 'pending');
    pool.$testReset();
    testMatch.same(pool.list(), []);
    await assert.doesNotReject(pool.$leyyo.verify());
  });
});

describe('[2.2] setup', () => {
  test('[2.2.1] a setup method is called once', () => {
    const setup = new ItemSetup(createOrmPool<Item>('item')).value('x');
    const error = testTool.errorOf(() => setup.value('y')) as DeveloperError;
    assert.equal(error.code, 'leyyo.orm.repeated-option');
    testMatch.like(error.params, { kind: 'item', method: 'value' });
  });

  test('[2.2.2] attach needs the required options', () => {
    const error = testTool.errorOf(() =>
      new ItemSetup(createOrmPool<Item>('item')).attach(),
    ) as DeveloperError;
    assert.equal(error.code, 'leyyo.orm.missing-options');
    testMatch.like(error.params, { method: 'value' });
  });

  test('[2.2.3] a setup is attached once and refuses changes afterwards', () => {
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
});
