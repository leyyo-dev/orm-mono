import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, envSource, Field, Injectable, type DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  Column,
  Index,
  InjectTypeorm,
  ManyToOne,
  OneToMany,
  OrmTypeorm,
  OrmTypeormHost,
  ormTypeormMetrics,
  PrimaryKey,
  TypeormEntity,
  typeormSchemas,
  typeorms,
} from '@leyyo/orm-typeorm';
import { InPair, Search } from '@leyyo/orm';
import { Max, MaxLength, Min } from '@leyyo/rule-validator';
import { SearchMemory, searches } from '@leyyo/search';
import { SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';
import { metricsRecorder } from '../../../test/support.ts';

class Address {
  @Field('text') city!: string;
}

@TypeormEntity('orm_typeorm_author')
class OrmTypeormAuthor {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(50) @Index({ isUnique: true }) name!: string;
  @Field('unknown') @OneToMany(() => OrmTypeormNote, 'author') notes!: OrmTypeormNote[];
}

@TypeormEntity('orm_typeorm_note')
@Index({ fields: ['status', 'score'] })
class OrmTypeormNote {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(20) title!: string;
  @Field('integer') @Min(0) @Max(10) score!: number;
  @Field("'draft' | 'sent'") status!: 'draft' | 'sent';
  @Field('text | null') body!: string | null;
  @Field('List<text>') tags!: string[];
  @Field(Address) address!: Address;
  @Field('bigint') @Column({ default: 0 }) views!: bigint;
  @Field('date | undefined') @Column({ createDate: true }) createdAt?: Date;
  @Field('unknown')
  @ManyToOne(() => OrmTypeormAuthor, { inverse: 'notes', onDelete: 'CASCADE' })
  author!: OrmTypeormAuthor;
}

@TypeormEntity('orm_typeorm_memo')
class OrmTypeormMemo {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @InPair() @Search('high') title!: string;
  @Field("'low' | 'high'") @Search('middle') level!: 'low' | 'high';
}

@TypeormEntity()
class NoKey {
  @Field('text') name!: string;
}

class Plain {
  @Field('text') name!: string;
}

const OPTIONS: SqlPostgresOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

afterEach(() => {
  typeorms.$testReset();
  searches.$testReset();
  ormTypeormMetrics.$testReset();
});

describe('[2.1] entity schema', () => {
  it('[2.1.1] builds the columns of the fields with the limits of their validators', () => {
    const { columns, tableName, name } = typeormSchemas.options(OrmTypeormNote);
    expect(name).toBe('OrmTypeormNote');
    expect(tableName).toBe('orm_typeorm_note');
    expect(columns['id']).toMatchObject({ type: 'integer', primary: true, generated: 'increment' });
    expect(columns['title']).toMatchObject({ type: 'varchar', length: 20 });
    expect(columns['title']?.nullable).toBeUndefined();
    expect(columns['status']).toMatchObject({ type: 'varchar', enum: ['draft', 'sent'] });
    expect(columns['body']).toMatchObject({ type: 'text', nullable: true });
    expect(columns['tags']).toMatchObject({ type: 'text', array: true });
    expect(columns['address']).toMatchObject({ type: 'jsonb' });
    expect(columns['views']).toMatchObject({ type: 'bigint', default: 0 });
    expect(columns['createdAt']).toMatchObject({ type: 'timestamptz', createDate: true });
    expect(columns['author']).toBeUndefined();
  });

  it('[2.1.2] builds the relations and the indexes', () => {
    const note = typeormSchemas.options(OrmTypeormNote);
    const noteRelations: Readonly<Record<string, unknown>> = note.relations ?? {};
    expect(noteRelations['author']).toMatchObject({
      type: 'many-to-one',
      target: 'OrmTypeormAuthor',
      inverseSide: 'notes',
      onDelete: 'CASCADE',
      joinColumn: true,
    });
    expect(note.indices).toEqual([{ columns: ['status', 'score'] }]);
    const author = typeormSchemas.options(OrmTypeormAuthor);
    const authorRelations: Readonly<Record<string, unknown>> = author.relations ?? {};
    expect(authorRelations['notes']).toMatchObject({
      type: 'one-to-many',
      inverseSide: 'author',
    });
    expect(author.indices).toEqual([{ columns: ['name'], unique: true }]);
  });

  it('[2.1.3] refuses a class without @TypeormEntity or without a primary key', () => {
    expect(testTool.codeOf(() => typeormSchemas.options(Plain))).toBe(
      'leyyo.orm.typeorm.not-an-entity',
    );
    expect(testTool.codeOf(() => typeormSchemas.options(NoKey))).toBe(
      'leyyo.orm.typeorm.no-primary-key',
    );
  });
});

describe('[2.2] setup', () => {
  it('[2.2.1] attaches an instance with its entities, main by default', () => {
    const main = OrmTypeorm.create()
      .configure('postgres', OPTIONS)
      .entities(OrmTypeormNote, OrmTypeormAuthor)
      .attach();
    expect(main.name).toBe('main');
    expect(typeorms.get()).toBe(main);
    expect(testTool.codeOf(() => main.native)).toBe('leyyo.orm.not-resolved');
  });

  it('[2.2.2] needs .configure(...) and entities, each once, and a known type', () => {
    expect(
      (
        testTool.errorOf(() =>
          OrmTypeorm.create().entities(OrmTypeormNote).attach(),
        ) as DeveloperError
      ).params,
    ).toMatchObject({
      method: 'configure',
    });
    typeorms.$testReset();
    expect(testTool.codeOf(() => OrmTypeorm.create('empty').entities())).toBe(
      'leyyo.orm.typeorm.no-entities',
    );
    expect(
      testTool.codeOf(() =>
        OrmTypeorm.create('spanner').configure('spanner' as 'postgres', OPTIONS),
      ),
    ).toBe('leyyo.orm.typeorm.unknown-type');
  });

  it('[2.2.3] an entity class is checked at attach', () => {
    expect(
      testTool.codeOf(() =>
        OrmTypeorm.create().configure('postgres', OPTIONS).entities(NoKey).attach(),
      ),
    ).toBe('leyyo.orm.typeorm.no-primary-key');
  });

  it('[2.2.4] @InjectTypeorm reads the pool on every access', () => {
    @Injectable()
    class Notes {
      @InjectTypeorm('notes') accessor db!: OrmTypeorm;
    }
    const notes = new Notes();
    expect(testTool.codeOf(() => notes.db)).toBe('leyyo.orm.not-found');
    const item = OrmTypeorm.create('notes')
      .configure('postgres', OPTIONS)
      .entities(OrmTypeormNote, OrmTypeormAuthor)
      .attach();
    expect(notes.db).toBe(item);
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

  it('[2.3.1] opens a data source, writes and reads entities with relations, and closes', async () => {
    const item = OrmTypeorm.create()
      .configure('postgres', options)
      .entities(OrmTypeormNote, OrmTypeormAuthor)
      .native({ synchronize: true })
      .attach();
    const host = new OrmTypeormHost();
    await host.resolve();
    try {
      await item.ping();
      const authors = item.repository(OrmTypeormAuthor);
      const notes = item.repository(OrmTypeormNote);
      const author = await authors.save(authors.create({ name: `a-${String(Date.now())}` }));
      const saved = await notes.save(
        notes.create({
          title: 'typeorm',
          score: 3,
          status: 'draft',
          body: null,
          tags: ['x', 'y'],
          address: { city: 'Izmir' },
          views: 7n,
          author,
        }),
      );
      const found = await notes.findOne({ where: { id: saved.id }, relations: { author: true } });
      expect(found).toBeInstanceOf(OrmTypeormNote);
      expect(found).toMatchObject({
        title: 'typeorm',
        tags: ['x', 'y'],
        address: { city: 'Izmir' },
        views: 7n,
        author: { name: author.name },
      });
      expect(found?.createdAt).toBeInstanceOf(Date);
      await authors.delete({ id: author.id });
      expect(await notes.findOneBy({ id: saved.id })).toBeNull();
    } finally {
      await host.close();
    }
    expect(testTool.codeOf(() => item.native)).toBe('leyyo.orm.not-resolved');
  });

  it('[2.3.2] keeps the search index of an entity current and answers pairs from it', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmTypeorm.create()
      .configure('postgres', options)
      .entities(OrmTypeormMemo)
      .native({ synchronize: true })
      .search()
      .attach();
    const host = new OrmTypeormHost();
    await host.resolve();
    try {
      const memos = item.repository(OrmTypeormMemo);
      await memos.clear();
      const first = await memos.save(memos.create({ title: 'Buy apples', level: 'low' }));
      const second = await memos.save(memos.create({ title: 'Fix the car', level: 'high' }));
      const found = await item.pairs(OrmTypeormMemo, { query: 'apples' });
      expect(found.items).toEqual([{ id: String(first.id), name: 'Buy apples' }]);
      const high = await item.search(OrmTypeormMemo, {
        where: [{ name: 'level', op: 'eq', values: ['high'] }],
      });
      expect(high.items.map((m) => m.title)).toEqual(['Fix the car']);
      second.title = 'Fix the bike';
      await memos.save(second);
      expect((await item.pairs(OrmTypeormMemo, { query: 'bike' })).items.map((p) => p.id)).toEqual([
        String(second.id),
      ]);
      await memos.remove(second);
      expect((await item.pairs(OrmTypeormMemo, { query: 'bike' })).items).toEqual([]);
      expect((await item.pairs(OrmTypeormMemo)).items.map((p) => p.name)).toEqual(['Buy apples']);
      expect(await item.reindex(OrmTypeormMemo)).toBe(1);
      await memos.clear();
    } finally {
      await host.close();
    }
  });

  it('[2.3.3] measures the queries by their first keyword, failed ones too', async () => {
    const { factory, counted } = metricsRecorder();
    ormTypeormMetrics.attach(factory);
    const item = OrmTypeorm.create()
      .configure('postgres', options)
      .entities(OrmTypeormMemo)
      .attach();
    const host = new OrmTypeormHost();
    await host.resolve();
    try {
      await item.native.query('SELECT 1');
      await expect(item.native.query('SELECT * FROM no_such_table')).rejects.toBeDefined();
    } finally {
      await host.close();
    }
    expect(counted).toEqual(
      expect.arrayContaining([
        'typeorm_queries_total connection=main,statement=select,result=ok',
        'typeorm_queries_total connection=main,statement=select,result=error',
      ]),
    );
  });

  it('[2.3.4] the index follows a commit, never a rollback, and its failure never fails the write', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmTypeorm.create()
      .configure('postgres', options)
      .entities(OrmTypeormMemo)
      .native({ synchronize: true })
      .search()
      .attach();
    const host = new OrmTypeormHost();
    await host.resolve();
    const memos = item.repository(OrmTypeormMemo);
    try {
      await memos.clear();
      await expect(
        item.native.transaction(async (manager) => {
          await manager.save(
            manager.create(OrmTypeormMemo, { title: 'Rolled back', level: 'low' }),
          );
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');
      expect((await item.pairs(OrmTypeormMemo, { query: 'rolled' })).pagination.total).toBe(0);
      await item.native.transaction(async (manager) => {
        await manager.save(manager.create(OrmTypeormMemo, { title: 'Committed', level: 'low' }));
      });
      expect((await item.pairs(OrmTypeormMemo, { query: 'committed' })).items).toHaveLength(1);
      vi.spyOn(engine, 'upsert').mockRejectedValue(new Error('engine down'));
      const saved = await memos.save(memos.create({ title: 'While down', level: 'low' }));
      expect(await memos.findOneBy({ id: saved.id })).not.toBeNull();
    } finally {
      vi.restoreAllMocks();
      await memos.clear();
      await host.close();
    }
  });
});
