import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, envSource, Field, Injectable } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { InLookup, Search } from '@leyyo/orm';
import {
  BelongsTo,
  HasMany,
  Index,
  InjectSequelize,
  OrmSequelize,
  OrmSequelizeHost,
  PrimaryKey,
  sequelize,
  SequelizeModel,
  sequelizeModels,
  sequelizes,
} from '@leyyo/orm-sequelize';
import { Max, MaxLength, Min } from '@leyyo/rule-validator';
import { SearchMemory, searches } from '@leyyo/search';
import { SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';
import { vitestKit } from '@leyyo/test/vitest';

@SequelizeModel('orm_sequelize_shelf')
class OrmSequelizeShelf {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(40)
  @Index({ isUnique: true })
  @InLookup()
  @Search('high')
  label!: string;
  @Field('unknown | undefined')
  @HasMany(() => OrmSequelizeItem, { foreignKey: 'shelfId' })
  items?: unknown;
}

@SequelizeModel('orm_sequelize_item')
@Index({ fields: ['kind', 'qty'] })
class OrmSequelizeItem {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(60)
  @InLookup()
  @Search('high')
  name!: string;
  @Field('leyyo.core.Integer')
  @Min(0)
  @Max(100)
  qty!: number;
  @Field("'tool' | 'part'")
  @Search('middle')
  kind!: 'tool' | 'part';
  @Field('List<leyyo.core.PlainText>')
  tags!: string[];
  @Field('leyyo.core.PlainText | null')
  note!: string | null;
  @Field('leyyo.core.Integer | undefined')
  shelfId?: number;
  @Field('unknown | undefined')
  @BelongsTo(() => OrmSequelizeShelf, { foreignKey: 'shelfId', onDelete: 'CASCADE' })
  shelf?: unknown;
}

@SequelizeModel()
class NoKey {
  @Field('leyyo.core.PlainText')
  name!: string;
}

const OPTIONS: SqlPostgresOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

afterEach(() => {
  sequelizes.$testReset();
  searches.$testReset();
});

describe('models', () => {
  test('[orm-t152] builds the attributes with the validations, the indexes and the table', () => {
    const { name, attributes, options } = sequelizeModels.definition(OrmSequelizeItem);
    const attrs = attributes as unknown as Record<string, Record<string, unknown>>;
    assert.equal(name, 'OrmSequelizeItem');
    assert.equal(options.tableName, 'orm_sequelize_item');
    testMatch.like(attrs['id'], { primaryKey: true, autoIncrement: true, allowNull: false });
    testMatch.like(attrs['name'], { allowNull: false, validate: { len: [0, 60] } });
    testMatch.like(attrs['qty'], { validate: { min: 0, max: 100, isInt: true } });
    testMatch.like(attrs['note'], { allowNull: true });
    assert.equal(attrs['shelf'], undefined);
    assert.equal(String(attrs['kind']?.['type']), 'ENUM');
    testMatch.same(options.indexes, [{ fields: ['kind', 'qty'] }]);
  });

  test('[orm-t153] refuses a class without a primary key', () => {
    assert.equal(
      testTool.codeOf(() => sequelizeModels.definition(NoKey)),
      'leyyo.orm.sequelize.no-primary-key',
    );
  });
});

describe('setup', () => {
  test('[orm-t154] attaches an instance, checks its models and is read through the pool', () => {
    const item = OrmSequelize.create()
      .configure('postgres', OPTIONS)
      .models(OrmSequelizeShelf, OrmSequelizeItem)
      .attach();
    assert.equal(sequelizes.get(), item);
    assert.equal(
      testTool.codeOf(() => item.native),
      'leyyo.orm.not-resolved',
    );
    sequelizes.$testReset();
    assert.equal(
      testTool.codeOf(() =>
        OrmSequelize.create().configure('postgres', OPTIONS).models(NoKey).attach(),
      ),
      'leyyo.orm.sequelize.no-primary-key',
    );
  });

  test('[orm-t155] @InjectSequelize reads the pool on every access', () => {
    @Injectable()
    class Store {
      @InjectSequelize('store')
      accessor db!: OrmSequelize;
    }
    const store = new Store();
    assert.equal(
      testTool.codeOf(() => store.db),
      'leyyo.orm.not-found',
    );
    const item = OrmSequelize.create('store')
      .configure('postgres', OPTIONS)
      .models(OrmSequelizeShelf, OrmSequelizeItem)
      .attach();
    assert.equal(store.db, item);
  });
});

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('SQL_POSTGRES')['host'] !== undefined;

describe.skipIf(!isSet)('PostgreSQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-sequelize',
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    kind: 'container',
  });
  let options: SqlPostgresOptions;

  beforeAll(() => {
    config.load({ sources: [envSource()] });
    options = config.get(SqlPostgresConfig);
  });

  test('[orm-t156] defines the models, writes, reads with associations, validates and searches', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmSequelize.create()
      .configure('postgres', options)
      .models(OrmSequelizeShelf, OrmSequelizeItem)
      .search()
      .attach();
    const host = new OrmSequelizeHost();
    await host.resolve();
    try {
      await item.ping();
      const db = item.native;
      await db.getQueryInterface().dropTable('orm_sequelize_item', {});
      await db.getQueryInterface().dropTable('orm_sequelize_shelf', {});
      await db.sync();
      const shelves = item.model(OrmSequelizeShelf);
      const items = item.model(OrmSequelizeItem);
      const shelf = await shelves.create({ label: 'Garage' });
      const drill = await items.create({
        name: 'Cordless drill',
        qty: 2,
        kind: 'tool',
        tags: ['power'],
        note: null,
        shelfId: shelf.id,
      });
      const found = await items.findByPk(drill.id, { include: 'shelf' });
      testMatch.like(found?.get({ plain: true }), {
        name: 'Cordless drill',
        tags: ['power'],
        shelf: { label: 'Garage' },
      });
      await assert.rejects(
        items.create({ name: 'Too many', qty: 101, kind: 'part', tags: [], note: null }),
        sequelize.ValidationError,
      );
      testMatch.same((await item.lookups(OrmSequelizeItem, { query: 'drill' })).items, [
        { id: String(drill.id), name: 'Cordless drill' },
      ]);
      drill.name = 'Hammer drill';
      await drill.save();
      testMatch.same(
        (await item.lookups(OrmSequelizeItem, { query: 'hammer' })).items.map((p) => p.id),
        [String(drill.id)],
      );
      await items.bulkCreate([
        { name: 'Wood screws', qty: 50, kind: 'part', tags: [], note: null },
      ]);
      assert.equal((await item.search(OrmSequelizeItem, { query: 'screws' })).items.length, 1);
      await drill.destroy();
      testMatch.same((await item.lookups(OrmSequelizeItem, { query: 'hammer' })).items, []);
      assert.equal(await item.reindex(OrmSequelizeShelf), 1);
      await db.getQueryInterface().dropTable('orm_sequelize_item', {});
      await db.getQueryInterface().dropTable('orm_sequelize_shelf', {});
    } finally {
      await host.close();
    }
    assert.equal(
      testTool.codeOf(() => item.native),
      'leyyo.orm.not-resolved',
    );
  });

  test('[orm-t157] the index follows a commit, never a rollback, and its failure never fails the write', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmSequelize.create()
      .configure('postgres', options)
      .models(OrmSequelizeShelf, OrmSequelizeItem)
      .search()
      .attach();
    const host = new OrmSequelizeHost();
    await host.resolve();
    const shelves = item.model(OrmSequelizeShelf);
    try {
      const tables = item.native.getQueryInterface();
      await tables.dropTable('orm_sequelize_item', {});
      await tables.dropTable('orm_sequelize_shelf', {});
      await item.native.sync();
      await assert.rejects(
        item.native.transaction(async (transaction) => {
          await shelves.create({ label: 'Rolled back' }, { transaction });
          throw new Error('roll back');
        }),
        { message: /roll back/ },
      );
      assert.equal(
        (await item.lookups(OrmSequelizeShelf, { query: 'rolled' })).pagination.total,
        0,
      );
      await item.native.transaction(async (transaction) => {
        await shelves.create({ label: 'Committed' }, { transaction });
      });
      assert.equal((await item.lookups(OrmSequelizeShelf, { query: 'committed' })).items.length, 1);
      vi.spyOn(engine, 'upsert').mockRejectedValue(new Error('engine down'));
      await shelves.create({ label: 'While down' });
      assert.equal(await shelves.count({ where: { label: 'While down' } }), 1);
    } finally {
      vi.restoreAllMocks();
      await host.close();
    }
  });
});
