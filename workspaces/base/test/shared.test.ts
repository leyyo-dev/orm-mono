import { describe, expect, it } from 'vitest';
import { DeveloperError, Field, Injectable, packageGuard, registry } from '@leyyo/core';
import {
  createOrmPool,
  ormHost,
  ormInject,
  ormRelational,
  ormSqlType,
  type OrmInfra,
  type OrmItem,
  type OrmSqlTypeAsker,
} from '@leyyo/orm';

/** An instance of the smallest adapter. */
class Item implements OrmItem {
  constructor(readonly name: string) {}
  resolve(): Promise<void> {
    return Promise.resolve();
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

/** The error a function throws, or a promise rejects with. */
const errorOf = async (fn: () => unknown): Promise<DeveloperError> => {
  try {
    await fn();
  } catch (e) {
    return e as DeveloperError;
  }
  throw new Error('no error');
};

const ASKER: OrmSqlTypeAsker = {
  kind: 'sample',
  label: 'Sample',
  className: 'OrmSample',
  hint: 'The sample needs its driver.',
};

describe('[7.1] relational decorators', () => {
  const decorators = ormRelational.create<{ readonly width?: number }>({
    prefix: 'Sample',
    own: 'Cell',
  });

  @decorators.entity('rows', { schema: 'public' })
  @decorators.index({ fields: ['a', 'b'], isUnique: true })
  class Row {
    @Field('integer') @decorators.primaryKey({ generated: 'increment' }) id!: number;
    @Field('text') @decorators.index() @decorators.own({ width: 3 }) a!: string;
    @Field('text') b!: string;
    @Field('unknown')
    @decorators.manyToOne(() => Row, { onDelete: 'SET NULL' })
    parent!: Row;
    @Field('unknown') @decorators.oneToMany(() => Row, 'parent') children!: Row[];
  }

  it('[7.1.1] keeps what the decorators say under the names of the adapter', () => {
    const { meta } = decorators;
    expect(meta.entity(Row)).toEqual({ schema: 'public', table: 'rows' });
    expect(meta.primaryKey(Row, 'id')).toEqual({ generated: 'increment' });
    expect(meta.indexes(Row)).toEqual([{ fields: ['a', 'b'], isUnique: true }]);
    expect(meta.indexes(Row, 'a')).toEqual([{}]);
    expect(meta.own(Row, 'a')).toEqual({ width: 3 });
    expect(meta.own(Row, 'b')).toBeUndefined();
    expect(meta.relation(Row, 'parent')).toMatchObject({
      kind: 'many-to-one',
      onDelete: 'SET NULL',
    });
    expect(meta.relation(Row, 'children')).toMatchObject({
      kind: 'one-to-many',
      inverse: 'parent',
    });
    expect(registry.get(decorators.entity).fqn).toBe('leyyo.orm.SampleEntity');
    expect(registry.get(decorators.own).fqn).toBe('leyyo.orm.SampleCell');
  });

  it('[7.1.2] defines the decorators of a name once per process', () => {
    const again = ormRelational.create<object>({ prefix: 'Sample', own: 'Cell' });
    expect(registry.get(again.entity)).toBe(registry.get(decorators.entity));
  });
});

describe('[7.2] injection', () => {
  it('[7.2.1] @Inject{prefix} reads the pool on every access', async () => {
    const pool = createOrmPool<Item>('sample');
    const InjectSample = ormInject.create('Sample', pool);
    @Injectable()
    class Reader {
      @InjectSample('reports') accessor item!: Item;
    }
    const reader = new Reader();
    expect((await errorOf(() => reader.item)).code).toBe('leyyo.orm.not-found');
    const item = new Item('reports');
    pool.$leyyo.add({}, item);
    expect(reader.item).toBe(item);
    expect(registry.get(InjectSample).fqn).toBe('leyyo.orm.InjectSample');
    expect(registry.get(InjectSample).tags).toEqual(['orm', 'sample']);
  });
});

describe('[7.3] host', () => {
  it('[7.3.1] opens the pool and attaches the infra only when the application has it', async () => {
    const pool = createOrmPool<Item>('sample');
    let loads = 0;
    const load = (): Promise<OrmInfra> => {
      loads++;
      return Promise.reject(new Error('not loaded'));
    };
    await ormHost.open(pool, load, () => ({ tech: 'sample', checks: [] }));
    expect(loads).toBe(packageGuard.has('@leyyo/app-infra') ? 1 : 0);
    await ormHost.close(pool);
  });
});

describe('[7.4] SQL types', () => {
  const TYPES = {
    postgres: {
      packageName: '@leyyo/sql-sample',
      config: 'leyyo.sql.sample.Config',
      load: () =>
        Promise.resolve({
          create: (name: string) => ({
            configure: (value: object | string) => ({
              $leyyo: { build: () => ({ name, value }) },
            }),
          }),
        }),
    },
    broken: {
      packageName: '@leyyo/sql-missing',
      config: 'leyyo.sql.missing.Config',
      load: () => Promise.reject(new Error('Cannot find package')),
    },
  };

  it('[7.4.1] gives the entry of a known type and refuses another', async () => {
    const about = { ...ASKER, about: 'a sample driver', usage: '.rows(...)' };
    expect(ormSqlType.entryOf(TYPES, 'postgres', about)).toBe(TYPES.postgres);
    for (const type of ['oracle', 'toString']) {
      const error = await errorOf(() => ormSqlType.entryOf(TYPES, type, about));
      expect(error).toBeInstanceOf(DeveloperError);
      expect(error.code).toBe('leyyo.orm.sample.unknown-type');
      expect(error.params['known']).toEqual(['postgres', 'broken']);
      expect(String(error.params['fix'])).toContain(
        "OrmSample.create().configure('postgres').rows(...)",
      );
    }
  });

  it('[7.4.2] builds the driver from the options or its config, and names a missing driver', async () => {
    const given = { name: 'reports', type: 'postgres' };
    expect(
      await ormSqlType.build(TYPES.postgres, { ...given, options: { host: 'h' } }, ASKER),
    ).toEqual({ name: 'reports', value: { host: 'h' } });
    expect(await ormSqlType.build(TYPES.postgres, { ...given, options: undefined }, ASKER)).toEqual(
      {
        name: 'reports',
        value: 'leyyo.sql.sample.Config',
      },
    );
    const error = await errorOf(() =>
      ormSqlType.build(TYPES.broken, { ...given, type: 'broken', options: undefined }, ASKER),
    );
    expect(error.code).toBe('leyyo.orm.sample.missing-driver');
    expect(error.params).toMatchObject({
      name: 'reports',
      type: 'broken',
      packageName: '@leyyo/sql-missing',
      reason: 'Cannot find package',
      hint: 'The sample needs its driver.',
    });
  });
});
