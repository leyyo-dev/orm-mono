import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, envSource, Field, Injectable } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { InPair, Search } from '@leyyo/orm';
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

@SequelizeModel('orm_sequelize_shelf')
class OrmSequelizeShelf {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(40) @Index({ isUnique: true }) @InPair() @Search('high') label!: string;
  @Field('unknown | undefined')
  @HasMany(() => OrmSequelizeItem, { foreignKey: 'shelfId' })
  items?: unknown;
}

@SequelizeModel('orm_sequelize_item')
@Index({ fields: ['kind', 'qty'] })
class OrmSequelizeItem {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(60) @InPair() @Search('high') name!: string;
  @Field('integer') @Min(0) @Max(100) qty!: number;
  @Field("'tool' | 'part'") @Search('middle') kind!: 'tool' | 'part';
  @Field('List<text>') tags!: string[];
  @Field('text | null') note!: string | null;
  @Field('integer | undefined') shelfId?: number;
  @Field('unknown | undefined')
  @BelongsTo(() => OrmSequelizeShelf, { foreignKey: 'shelfId', onDelete: 'CASCADE' })
  shelf?: unknown;
}

@SequelizeModel()
class NoKey {
  @Field('text') name!: string;
}

const OPTIONS: SqlPostgresOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

afterEach(() => {
  sequelizes.$testReset();
  searches.$testReset();
});

describe('[2.1] models', () => {
  it('[2.1.1] builds the attributes with the validations, the indexes and the table', () => {
    const { name, attributes, options } = sequelizeModels.definition(OrmSequelizeItem);
    const attrs = attributes as unknown as Record<string, Record<string, unknown>>;
    expect(name).toBe('OrmSequelizeItem');
    expect(options.tableName).toBe('orm_sequelize_item');
    expect(attrs['id']).toMatchObject({ primaryKey: true, autoIncrement: true, allowNull: false });
    expect(attrs['name']).toMatchObject({ allowNull: false, validate: { len: [0, 60] } });
    expect(attrs['qty']).toMatchObject({ validate: { min: 0, max: 100, isInt: true } });
    expect(attrs['note']).toMatchObject({ allowNull: true });
    expect(attrs['shelf']).toBeUndefined();
    expect(String(attrs['kind']?.['type'])).toBe('ENUM');
    expect(options.indexes).toEqual([{ fields: ['kind', 'qty'] }]);
  });

  it('[2.1.2] refuses a class without a primary key', () => {
    expect(testTool.codeOf(() => sequelizeModels.definition(NoKey))).toBe(
      'leyyo.orm.sequelize.no-primary-key',
    );
  });
});

describe('[2.2] setup', () => {
  it('[2.2.1] attaches an instance, checks its models and is read through the pool', () => {
    const item = OrmSequelize.create()
      .configure('postgres', OPTIONS)
      .models(OrmSequelizeShelf, OrmSequelizeItem)
      .attach();
    expect(sequelizes.get()).toBe(item);
    expect(testTool.codeOf(() => item.native)).toBe('leyyo.orm.not-resolved');
    sequelizes.$testReset();
    expect(
      testTool.codeOf(() =>
        OrmSequelize.create().configure('postgres', OPTIONS).models(NoKey).attach(),
      ),
    ).toBe('leyyo.orm.sequelize.no-primary-key');
  });

  it('[2.2.2] @InjectSequelize reads the pool on every access', () => {
    @Injectable()
    class Store {
      @InjectSequelize('store') accessor db!: OrmSequelize;
    }
    const store = new Store();
    expect(testTool.codeOf(() => store.db)).toBe('leyyo.orm.not-found');
    const item = OrmSequelize.create('store')
      .configure('postgres', OPTIONS)
      .models(OrmSequelizeShelf, OrmSequelizeItem)
      .attach();
    expect(store.db).toBe(item);
  });
});

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('SQL_POSTGRES')['host'] !== undefined;

describe.skipIf(!isSet)('[2.3] PostgreSQL server', () => {
  let options: SqlPostgresOptions;

  beforeAll(() => {
    config.load({ sources: [envSource()] });
    options = config.get(SqlPostgresConfig);
  });

  it('[2.3.1] defines the models, writes, reads with associations, validates and searches', async () => {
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
      expect(found?.get({ plain: true })).toMatchObject({
        name: 'Cordless drill',
        tags: ['power'],
        shelf: { label: 'Garage' },
      });
      await expect(
        items.create({ name: 'Too many', qty: 101, kind: 'part', tags: [], note: null }),
      ).rejects.toBeInstanceOf(sequelize.ValidationError);
      expect((await item.pairs(OrmSequelizeItem, { query: 'drill' })).items).toEqual([
        { id: String(drill.id), name: 'Cordless drill' },
      ]);
      drill.name = 'Hammer drill';
      await drill.save();
      expect(
        (await item.pairs(OrmSequelizeItem, { query: 'hammer' })).items.map((p) => p.id),
      ).toEqual([String(drill.id)]);
      await items.bulkCreate([
        { name: 'Wood screws', qty: 50, kind: 'part', tags: [], note: null },
      ]);
      expect((await item.search(OrmSequelizeItem, { query: 'screws' })).items).toHaveLength(1);
      await drill.destroy();
      expect((await item.pairs(OrmSequelizeItem, { query: 'hammer' })).items).toEqual([]);
      expect(await item.reindex(OrmSequelizeShelf)).toBe(1);
      await db.getQueryInterface().dropTable('orm_sequelize_item', {});
      await db.getQueryInterface().dropTable('orm_sequelize_shelf', {});
    } finally {
      await host.close();
    }
    expect(testTool.codeOf(() => item.native)).toBe('leyyo.orm.not-resolved');
  });

  it('[2.3.2] the index follows a commit, never a rollback, and its failure never fails the write', async () => {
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
      await expect(
        item.native.transaction(async (transaction) => {
          await shelves.create({ label: 'Rolled back' }, { transaction });
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');
      expect((await item.pairs(OrmSequelizeShelf, { query: 'rolled' })).pagination.total).toBe(0);
      await item.native.transaction(async (transaction) => {
        await shelves.create({ label: 'Committed' }, { transaction });
      });
      expect((await item.pairs(OrmSequelizeShelf, { query: 'committed' })).items).toHaveLength(1);
      vi.spyOn(engine, 'upsert').mockRejectedValue(new Error('engine down'));
      await shelves.create({ label: 'While down' });
      expect(await shelves.count({ where: { label: 'While down' } })).toBe(1);
    } finally {
      vi.restoreAllMocks();
      await host.close();
    }
  });
});
