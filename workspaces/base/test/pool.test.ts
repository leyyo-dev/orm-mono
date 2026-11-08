import { describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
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

/** The error a function throws. */
const errorOf = (fn: () => unknown): DeveloperError => {
  try {
    fn();
  } catch (e) {
    return e as DeveloperError;
  }
  throw new Error('no error');
};

describe('[2.1] pool', () => {
  it('[2.1.1] keeps the attached instances by name, main by default', () => {
    const pool = createOrmPool<Item>('item');
    const main = new ItemSetup(pool).value('x').attach();
    const reports = new ItemSetup(pool, 'reports').value('x').attach();
    expect(pool.get()).toBe(main);
    expect(pool.get('reports')).toBe(reports);
    expect(pool.find('none')).toBeUndefined();
    expect(pool.list()).toEqual([main, reports]);
    expect(pool.kind).toBe('item');
  });

  it('[2.1.2] get of a missing name throws not-found with the kind', () => {
    const error = errorOf(() => createOrmPool<Item>('item').get('none'));
    expect(error.code).toBe('leyyo.orm.not-found');
    expect(error.params).toMatchObject({ kind: 'item', name: 'none' });
  });

  it('[2.1.3] refuses a second instance of a name and a name that is not kebab-case', () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool).value('x').attach();
    expect(errorOf(() => new ItemSetup(pool).value('x').attach()).code).toBe(
      'leyyo.orm.duplicate-name',
    );
    expect(errorOf(() => new ItemSetup(pool, 'Bad_Name').value('x').attach()).code).toBe(
      'leyyo.orm.invalid-name',
    );
  });

  it('[2.1.4] verify stops on a setup never attached, then resolves every instance', async () => {
    const pool = createOrmPool<Item>('item');
    const setup = new ItemSetup(pool);
    await expect(pool.$leyyo.verify()).rejects.toMatchObject({ code: 'leyyo.orm.not-attached' });
    const item = setup.value('x').attach();
    await pool.$leyyo.verify();
    expect(item.calls).toEqual(['resolve']);
  });

  it('[2.1.5] close closes every instance, also after one fails', async () => {
    const pool = createOrmPool<Item>('item');
    const broken = new ItemSetup(pool, 'broken').value('x').attach();
    const fine = new ItemSetup(pool, 'fine').value('x').attach();
    await pool.$leyyo.close();
    expect(broken.calls).toEqual(['close']);
    expect(fine.calls).toEqual(['close']);
  });

  it('[2.1.6] $testReset forgets instances and setups', async () => {
    const pool = createOrmPool<Item>('item');
    new ItemSetup(pool).value('x').attach();
    new ItemSetup(pool, 'pending');
    pool.$testReset();
    expect(pool.list()).toEqual([]);
    await expect(pool.$leyyo.verify()).resolves.toBeUndefined();
  });
});

describe('[2.2] setup', () => {
  it('[2.2.1] a setup method is called once', () => {
    const setup = new ItemSetup(createOrmPool<Item>('item')).value('x');
    const error = errorOf(() => setup.value('y'));
    expect(error.code).toBe('leyyo.orm.repeated-option');
    expect(error.params).toMatchObject({ kind: 'item', method: 'value' });
  });

  it('[2.2.2] attach needs the required options', () => {
    const error = errorOf(() => new ItemSetup(createOrmPool<Item>('item')).attach());
    expect(error.code).toBe('leyyo.orm.missing-options');
    expect(error.params).toMatchObject({ method: 'value' });
  });

  it('[2.2.3] a setup is attached once and refuses changes afterwards', () => {
    const setup = new ItemSetup(createOrmPool<Item>('item')).value('x');
    setup.attach();
    expect(errorOf(() => setup.attach()).code).toBe('leyyo.orm.attached');
    expect(errorOf(() => setup.value('y')).code).toBe('leyyo.orm.attached');
  });
});
