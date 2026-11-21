import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, Field, healthChecks, Injectable, registry } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  createOrmPool,
  ormHost,
  ormInject,
  ormRelational,
  ormSqlType,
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

const ASKER: OrmSqlTypeAsker = {
  unknownTypeKey: 'leyyo.orm.sample.unknown-type',
  missingDriverKey: 'leyyo.orm.sample.missing-driver',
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
    @Field('leyyo.core.Integer') @decorators.primaryKey({ generated: 'increment' }) id!: number;
    @Field('leyyo.core.PlainText') @decorators.index() @decorators.own({ width: 3 }) a!: string;
    @Field('leyyo.core.PlainText') b!: string;
    @Field('unknown')
    @decorators.manyToOne(() => Row, { onDelete: 'SET NULL' })
    parent!: Row;
    @Field('unknown') @decorators.oneToMany(() => Row, 'parent') children!: Row[];
  }

  test('[7.1.1] keeps what the decorators say under the names of the adapter', () => {
    const { meta } = decorators;
    testMatch.same(meta.entity(Row), { schema: 'public', table: 'rows' });
    testMatch.same(meta.primaryKey(Row, 'id'), { generated: 'increment' });
    testMatch.same(meta.indexes(Row), [{ fields: ['a', 'b'], isUnique: true }]);
    testMatch.same(meta.indexes(Row, 'a'), [{}]);
    testMatch.same(meta.own(Row, 'a'), { width: 3 });
    assert.equal(meta.own(Row, 'b'), undefined);
    testMatch.like(meta.relation(Row, 'parent'), {
      kind: 'many-to-one',
      onDelete: 'SET NULL',
    });
    testMatch.like(meta.relation(Row, 'children'), {
      kind: 'one-to-many',
      inverse: 'parent',
    });
    assert.equal(registry.get(decorators.entity).fqn, 'leyyo.orm.SampleEntity');
    assert.equal(registry.get(decorators.own).fqn, 'leyyo.orm.SampleCell');
  });

  test('[7.1.2] defines the decorators of a name once per process', () => {
    const again = ormRelational.create<object>({ prefix: 'Sample', own: 'Cell' });
    assert.equal(registry.get(again.entity), registry.get(decorators.entity));
  });
});

describe('[7.2] injection', () => {
  test('[7.2.1] @Inject{prefix} reads the pool on every access', async () => {
    const pool = createOrmPool<Item>('sample');
    const InjectSample = ormInject.create('Sample', pool);
    @Injectable()
    class Reader {
      @InjectSample('reports') accessor item!: Item;
    }
    const reader = new Reader();
    assert.equal(await testTool.rejectionCodeOf(() => reader.item), 'leyyo.orm.not-found');
    const item = new Item('reports');
    pool.$leyyo.add({}, item);
    assert.equal(reader.item, item);
    assert.equal(registry.get(InjectSample).fqn, 'leyyo.orm.InjectSample');
    testMatch.same(registry.get(InjectSample).tags, ['orm', 'sample']);
  });
});

describe('[7.3] host', () => {
  test('[7.3.1] opens the pool and registers the checks of the target in the core', async () => {
    const pool = createOrmPool<Item>('sample');
    const ping = (): Promise<void> => Promise.resolve();
    await ormHost.open(pool, () => ({ tech: 'sample', checks: [['main', ping]] }));
    // Registered in the core, whether a health package is plugged in or not.
    assert.ok(healthChecks.has('orm-sample-main'));
    assert.equal(healthChecks.isOn, false);
    await ormHost.close(pool);
    healthChecks.$testReset();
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

  test('[7.4.1] gives the entry of a known type and refuses another', async () => {
    const about = { ...ASKER, about: 'a sample driver', usage: '.rows(...)' };
    assert.equal(ormSqlType.entryOf(TYPES, 'postgres', about), TYPES.postgres);
    for (const type of ['oracle', 'toString']) {
      const error = (await testTool.rejectionOf(() =>
        ormSqlType.entryOf(TYPES, type, about),
      )) as DeveloperError;
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.orm.sample.unknown-type');
      testMatch.same(error.params['known'], ['postgres', 'broken']);
      assert.ok(
        String(error.params['fix']).includes("OrmSample.create().configure('postgres').rows(...)"),
      );
    }
  });

  test('[7.4.2] builds the driver from the options or its config, and names a missing driver', async () => {
    const given = { name: 'reports', type: 'postgres' };
    testMatch.same(
      await ormSqlType.build(TYPES.postgres, { ...given, options: { host: 'h' } }, ASKER),
      { name: 'reports', value: { host: 'h' } },
    );
    testMatch.same(
      await ormSqlType.build(TYPES.postgres, { ...given, options: undefined }, ASKER),
      {
        name: 'reports',
        value: 'leyyo.sql.sample.Config',
      },
    );
    const error = (await testTool.rejectionOf(() =>
      ormSqlType.build(TYPES.broken, { ...given, type: 'broken', options: undefined }, ASKER),
    )) as DeveloperError;
    assert.equal(error.code, 'leyyo.orm.sample.missing-driver');
    testMatch.like(error.params, {
      name: 'reports',
      type: 'broken',
      packageName: '@leyyo/sql-missing',
      reason: 'Cannot find package',
      hint: 'The sample needs its driver.',
    });
  });
});
