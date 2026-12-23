import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, envSource, Field, Injectable, type DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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
import { InLookup, Search } from '@leyyo/orm';
import { Max, MaxLength, Min } from '@leyyo/rule-validator';
import { SearchMemory, searches } from '@leyyo/search';
import { SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';
import { vitestKit } from '@leyyo/test/vitest';
import { infraReset, metricsRecorder } from '../../../test/support.ts';

class Address {
  @Field('leyyo.core.PlainText')
  city!: string;
}

@TypeormEntity('orm_typeorm_author')
class OrmTypeormAuthor {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(50)
  @Index({ isUnique: true })
  name!: string;
  @Field('unknown')
  @OneToMany(() => OrmTypeormNote, 'author')
  notes!: OrmTypeormNote[];
}

@TypeormEntity('orm_typeorm_note')
@Index({ fields: ['status', 'score'] })
class OrmTypeormNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(20)
  title!: string;
  @Field('leyyo.core.Integer')
  @Min(0)
  @Max(10)
  score!: number;
  @Field("'draft' | 'sent'")
  status!: 'draft' | 'sent';
  @Field('leyyo.core.PlainText | null')
  body!: string | null;
  @Field('List<leyyo.core.PlainText>')
  tags!: string[];
  @Field(Address)
  address!: Address;
  @Field('bigint')
  @Column({ default: 0 })
  views!: bigint;
  @Field('date | undefined')
  @Column({ createDate: true })
  createdAt?: Date;
  @Field('unknown')
  @ManyToOne(() => OrmTypeormAuthor, { inverse: 'notes', onDelete: 'CASCADE' })
  author!: OrmTypeormAuthor;
}

@TypeormEntity('orm_typeorm_memo')
class OrmTypeormMemo {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @InLookup()
  @Search('high')
  title!: string;
  @Field("'low' | 'high'")
  @Search('middle')
  level!: 'low' | 'high';
}

@TypeormEntity()
class NoKey {
  @Field('leyyo.core.PlainText')
  name!: string;
}

class Plain {
  @Field('leyyo.core.PlainText')
  name!: string;
}

const OPTIONS: SqlPostgresOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

afterEach(() => {
  typeorms.$testReset();
  searches.$testReset();
  ormTypeormMetrics.$testReset();
  infraReset();
});

describe('entity schema', () => {
  test('[orm-t176] builds the columns of the fields with the limits of their validators', () => {
    const { columns, tableName, name } = typeormSchemas.options(OrmTypeormNote);
    assert.equal(name, 'OrmTypeormNote');
    assert.equal(tableName, 'orm_typeorm_note');
    testMatch.like(columns['id'], { type: 'integer', primary: true, generated: 'increment' });
    testMatch.like(columns['title'], { type: 'varchar', length: 20 });
    assert.equal(columns['title']?.nullable, undefined);
    testMatch.like(columns['status'], { type: 'varchar', enum: ['draft', 'sent'] });
    testMatch.like(columns['body'], { type: 'text', nullable: true });
    testMatch.like(columns['tags'], { type: 'text', array: true });
    testMatch.like(columns['address'], { type: 'jsonb' });
    testMatch.like(columns['views'], { type: 'bigint', default: 0 });
    testMatch.like(columns['createdAt'], { type: 'timestamptz', createDate: true });
    assert.equal(columns['author'], undefined);
  });

  test('[orm-t177] builds the relations and the indexes', () => {
    const note = typeormSchemas.options(OrmTypeormNote);
    const noteRelations: Readonly<Record<string, unknown>> = note.relations ?? {};
    testMatch.like(noteRelations['author'], {
      type: 'many-to-one',
      target: 'OrmTypeormAuthor',
      inverseSide: 'notes',
      onDelete: 'CASCADE',
      joinColumn: true,
    });
    testMatch.same(note.indices, [{ columns: ['status', 'score'] }]);
    const author = typeormSchemas.options(OrmTypeormAuthor);
    const authorRelations: Readonly<Record<string, unknown>> = author.relations ?? {};
    testMatch.like(authorRelations['notes'], {
      type: 'one-to-many',
      inverseSide: 'author',
    });
    testMatch.same(author.indices, [{ columns: ['name'], unique: true }]);
  });

  test('[orm-t178] refuses a class without @TypeormEntity or without a primary key', () => {
    assert.equal(
      testTool.codeOf(() => typeormSchemas.options(Plain)),
      'leyyo.orm.typeorm.not-an-entity',
    );
    assert.equal(
      testTool.codeOf(() => typeormSchemas.options(NoKey)),
      'leyyo.orm.typeorm.no-primary-key',
    );
  });
});

describe('setup', () => {
  test('[orm-t179] attaches an instance with its entities, main by default', () => {
    const main = OrmTypeorm.create()
      .configure('postgres', OPTIONS)
      .entities(OrmTypeormNote, OrmTypeormAuthor)
      .attach();
    assert.equal(main.name, 'main');
    assert.equal(typeorms.get(), main);
    assert.equal(
      testTool.codeOf(() => main.native),
      'leyyo.orm.not-resolved',
    );
  });

  test('[orm-t180] needs .configure(...) and entities, each once, and a known type', () => {
    testMatch.like(
      (
        testTool.errorOf(() =>
          OrmTypeorm.create().entities(OrmTypeormNote).attach(),
        ) as DeveloperError
      ).params,
      {
        method: 'configure',
      },
    );
    typeorms.$testReset();
    assert.equal(
      testTool.codeOf(() => OrmTypeorm.create('empty').entities()),
      'leyyo.orm.typeorm.no-entities',
    );
    assert.equal(
      testTool.codeOf(() =>
        OrmTypeorm.create('spanner').configure('spanner' as 'postgres', OPTIONS),
      ),
      'leyyo.orm.typeorm.unknown-type',
    );
  });

  test('[orm-t181] an entity class is checked at attach', () => {
    assert.equal(
      testTool.codeOf(() =>
        OrmTypeorm.create().configure('postgres', OPTIONS).entities(NoKey).attach(),
      ),
      'leyyo.orm.typeorm.no-primary-key',
    );
  });

  test('[orm-t182] @InjectTypeorm reads the pool on every access', () => {
    @Injectable()
    class Notes {
      @InjectTypeorm('notes')
      accessor db!: OrmTypeorm;
    }
    const notes = new Notes();
    assert.equal(
      testTool.codeOf(() => notes.db),
      'leyyo.orm.not-found',
    );
    const item = OrmTypeorm.create('notes')
      .configure('postgres', OPTIONS)
      .entities(OrmTypeormNote, OrmTypeormAuthor)
      .attach();
    assert.equal(notes.db, item);
  });
});

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('SQL_POSTGRES')['host'] !== undefined;

describe.skipIf(!isSet)('PostgreSQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-typeorm',
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    kind: 'container',
  });
  let options: SqlPostgresOptions;

  beforeAll(() => {
    config.load({ sources: [envSource()] });
    options = config.get(SqlPostgresConfig);
  });

  test('[orm-t183] opens a data source, writes and reads entities with relations, and closes', async () => {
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
      assert.ok(found instanceof OrmTypeormNote);
      testMatch.like(found, {
        title: 'typeorm',
        tags: ['x', 'y'],
        address: { city: 'Izmir' },
        views: 7n,
        author: { name: author.name },
      });
      assert.ok(found.createdAt instanceof Date);
      await authors.delete({ id: author.id });
      assert.equal(await notes.findOneBy({ id: saved.id }), null);
    } finally {
      await host.close();
    }
    assert.equal(
      testTool.codeOf(() => item.native),
      'leyyo.orm.not-resolved',
    );
  });

  test('[orm-t184] keeps the search index of an entity current and answers lookups from it', async () => {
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
      const found = await item.lookups(OrmTypeormMemo, { query: 'apples' });
      testMatch.same(found.items, [{ id: String(first.id), name: 'Buy apples' }]);
      const high = await item.search(OrmTypeormMemo, {
        where: [{ name: 'level', op: 'eq', values: ['high'] }],
      });
      testMatch.same(
        high.items.map((m) => m.title),
        ['Fix the car'],
      );
      second.title = 'Fix the bike';
      await memos.save(second);
      testMatch.same(
        (await item.lookups(OrmTypeormMemo, { query: 'bike' })).items.map((p) => p.id),
        [String(second.id)],
      );
      await memos.remove(second);
      testMatch.same((await item.lookups(OrmTypeormMemo, { query: 'bike' })).items, []);
      testMatch.same(
        (await item.lookups(OrmTypeormMemo)).items.map((p) => p.name),
        ['Buy apples'],
      );
      assert.equal(await item.reindex(OrmTypeormMemo), 1);
      await memos.clear();
    } finally {
      await host.close();
    }
  });

  test('[orm-t185] measures the queries by their first keyword, failed ones too', async () => {
    const recorder = metricsRecorder();
    const item = OrmTypeorm.create()
      .configure('postgres', options)
      .entities(OrmTypeormMemo)
      .attach();
    const host = new OrmTypeormHost();
    await host.resolve();
    try {
      await item.native.query('SELECT 1');
      await assert.rejects(item.native.query('SELECT * FROM no_such_table'));
    } finally {
      await host.close();
    }
    testMatch.same(
      recorder.counted(),
      testMatch.someOf([
        'typeorm_queries_total connection=main,statement=select,result=ok',
        'typeorm_queries_total connection=main,statement=select,result=error',
      ]),
    );
  });

  test('[orm-t186] the index follows a commit, never a rollback, and its failure never fails the write', async () => {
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
      await assert.rejects(
        item.native.transaction(async (manager) => {
          await manager.save(
            manager.create(OrmTypeormMemo, { title: 'Rolled back', level: 'low' }),
          );
          throw new Error('roll back');
        }),
        { message: /roll back/ },
      );
      assert.equal((await item.lookups(OrmTypeormMemo, { query: 'rolled' })).pagination.total, 0);
      await item.native.transaction(async (manager) => {
        await manager.save(manager.create(OrmTypeormMemo, { title: 'Committed', level: 'low' }));
      });
      assert.equal((await item.lookups(OrmTypeormMemo, { query: 'committed' })).items.length, 1);
      vi.spyOn(engine, 'upsert').mockRejectedValue(new Error('engine down'));
      const saved = await memos.save(memos.create({ title: 'While down', level: 'low' }));
      assert.notEqual(await memos.findOneBy({ id: saved.id }), null);
    } finally {
      vi.restoreAllMocks();
      await memos.clear();
      await host.close();
    }
  });
});
