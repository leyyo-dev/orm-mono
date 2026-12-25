import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, envSource, Field, Injectable } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Index,
  InjectMikroorm,
  ManyToOne,
  mikroormSchemas,
  mikroorms,
  MikroormEntity,
  OneToMany,
  OrmMikroorm,
  OrmMikroormHost,
  PrimaryKey,
  Property,
} from '@leyyo/orm-mikroorm';
import { InLookup, Search } from '@leyyo/orm';
import { MaxLength } from '@leyyo/rule-validator';
import { SearchMemory, searches } from '@leyyo/search';
import { sqls } from '@leyyo/sql';
import { SqlPostgres, SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';
import { vitestKit } from '@leyyo/test/vitest';

@MikroormEntity('orm_mikroorm_author')
class OrmMikroormAuthor {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(50)
  @Index({ isUnique: true })
  @InLookup()
  @Search('high')
  name!: string;
  @Field('unknown | undefined')
  @OneToMany(() => OrmMikroormBook, 'author')
  books?: unknown;
}

@MikroormEntity('orm_mikroorm_book')
@Index({ fields: ['status', 'pages'] })
class OrmMikroormBook {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(80)
  @InLookup()
  @Search('high')
  title!: string;
  @Field('leyyo.core.Integer')
  pages!: number;
  @Field("'draft' | 'out'")
  @Search('middle')
  status!: 'draft' | 'out';
  @Field('List<leyyo.core.PlainText>')
  tags!: string[];
  @Field('leyyo.core.PlainText | null')
  @Property({ default: null })
  note!: string | null;
  @Field('unknown')
  @ManyToOne(() => OrmMikroormAuthor, { inverse: 'books', onDelete: 'CASCADE' })
  author!: OrmMikroormAuthor;
}

@MikroormEntity()
class NoKey {
  @Field('leyyo.core.PlainText')
  name!: string;
}

const OPTIONS: SqlPostgresOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

afterEach(() => {
  mikroorms.$testReset();
  sqls.$testReset();
  searches.$testReset();
});

describe('entity schema', () => {
  test('[orm-t88] builds the properties, the relations and the indexes', () => {
    const meta = mikroormSchemas.metadata(OrmMikroormBook) as unknown as {
      tableName: string;
      properties: Record<string, Record<string, unknown>>;
      indexes: unknown[];
    };
    assert.equal(meta.tableName, 'orm_mikroorm_book');
    testMatch.like(meta.properties['id'], {
      type: 'integer',
      primary: true,
      autoincrement: true,
    });
    testMatch.like(meta.properties['title'], { type: 'string', length: 80 });
    testMatch.like(meta.properties['status'], { enum: true, items: ['draft', 'out'] });
    testMatch.like(meta.properties['tags'], { type: 'json' });
    testMatch.like(meta.properties['note'], { type: 'text', nullable: true, default: null });
    testMatch.like(meta.properties['author'], {
      kind: 'm:1',
      inversedBy: 'books',
      deleteRule: 'cascade',
    });
    testMatch.same(meta.indexes, [{ properties: ['status', 'pages'] }]);
    const author = mikroormSchemas.metadata(OrmMikroormAuthor) as unknown as {
      properties: Record<string, Record<string, unknown>>;
      uniques: unknown[];
    };
    testMatch.like(author.properties['books'], { kind: '1:m', mappedBy: 'author' });
    testMatch.same(author.uniques, [{ properties: ['name'] }]);
  });

  test('[orm-t89] refuses a class without a primary key', () => {
    assert.equal(
      testTool.codeOf(() => mikroormSchemas.metadata(NoKey)),
      'leyyo.orm.mikroorm.no-primary-key',
    );
  });

  test('[orm-t90] takes the referential actions as SQL writes them, gives them to MikroORM in lower case', () => {
    @MikroormEntity()
    class OrmMikroormNote {
      @Field('leyyo.core.Integer')
      @PrimaryKey()
      id!: number;
      @Field('unknown')
      @ManyToOne(() => OrmMikroormAuthor, { onDelete: 'SET NULL' })
      author!: OrmMikroormAuthor;
      @Field('unknown')
      @ManyToOne(() => OrmMikroormAuthor, { onDelete: 'NO ACTION' })
      editor!: OrmMikroormAuthor;
    }
    const meta = mikroormSchemas.metadata(OrmMikroormNote) as unknown as {
      properties: Record<string, Record<string, unknown>>;
    };
    testMatch.like(meta.properties['author'], { deleteRule: 'set null' });
    testMatch.like(meta.properties['editor'], { deleteRule: 'no action' });
  });
});

describe('setup', () => {
  test('[orm-t91] attaches an instance, checks its entities and is read through the pool', () => {
    const item = OrmMikroorm.create()
      .configure('postgres', OPTIONS)
      .entities(OrmMikroormBook, OrmMikroormAuthor)
      .attach();
    assert.equal(mikroorms.get(), item);
    assert.equal(
      testTool.codeOf(() => item.native),
      'leyyo.orm.not-resolved',
    );
    mikroorms.$testReset();
    assert.equal(
      testTool.codeOf(() =>
        OrmMikroorm.create().configure('postgres', OPTIONS).entities(NoKey).attach(),
      ),
      'leyyo.orm.mikroorm.no-primary-key',
    );
  });

  test('[orm-t92] @InjectMikroorm reads the pool on every access', () => {
    @Injectable()
    class Books {
      @InjectMikroorm('books')
      accessor db!: OrmMikroorm;
    }
    const books = new Books();
    assert.equal(
      testTool.codeOf(() => books.db),
      'leyyo.orm.not-found',
    );
    const item = OrmMikroorm.create('books')
      .configure('postgres', OPTIONS)
      .entities(OrmMikroormBook, OrmMikroormAuthor)
      .attach();
    assert.equal(books.db, item);
  });
});

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('SQL_POSTGRES')['host'] !== undefined;

describe.skipIf(!isSet)('PostgreSQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-mikroorm',
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    kind: 'container',
  });
  let options: SqlPostgresOptions;

  beforeAll(() => {
    config.load({ sources: [envSource()] });
    options = config.get(SqlPostgresConfig);
  });

  test('[orm-t270] a shared connection nothing used yet is opened with the instance, so the application starts', async () => {
    const database = SqlPostgres.create().configure(options).attach();
    try {
      const item = OrmMikroorm.create()
        .configure('postgres', options)
        .entities(OrmMikroormBook, OrmMikroormAuthor)
        .attach();
      const host = new OrmMikroormHost();
      await host.resolve();
      assert.equal(item.isOwned, false);
      await assert.doesNotReject(item.fork().getConnection().execute('SELECT 1'));
      await host.close();
    } finally {
      await database.close();
    }
  });

  test('[orm-t93] shares an attached pool, writes, reads, searches, and leaves the pool open', async () => {
    const database = SqlPostgres.create().configure(options).attach();
    await database.connect();
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    try {
      const item = OrmMikroorm.create()
        .configure('postgres', options)
        .entities(OrmMikroormBook, OrmMikroormAuthor)
        .search()
        .attach();
      const host = new OrmMikroormHost();
      await host.resolve();
      assert.equal(item.isOwned, false);
      assert.equal(item.database, database);
      // Only the tables of the test: other test files change the same database meanwhile.
      const connection = item.fork().getConnection();
      const drop = 'DROP TABLE IF EXISTS orm_mikroorm_book, orm_mikroorm_author CASCADE';
      await connection.execute(drop);
      await connection.execute(await item.native.schema.getCreateSchemaSQL({ wrap: false }));
      const em = item.fork();
      const author = em.create(OrmMikroormAuthor, { name: 'Ursula' });
      const book = em.create(OrmMikroormBook, {
        title: 'The Dispossessed',
        pages: 387,
        status: 'out',
        tags: ['sf'],
        note: null,
        author,
      });
      await em.flush();
      const found = await item
        .fork()
        .findOneOrFail(OrmMikroormBook, book.id, { populate: ['author'] });
      assert.ok(found instanceof OrmMikroormBook);
      testMatch.like(found, {
        title: 'The Dispossessed',
        tags: ['sf'],
        author: { name: 'Ursula' },
      });
      testMatch.same((await item.lookups(OrmMikroormBook, { query: 'dispossessed' })).items, [
        { id: String(book.id), name: 'The Dispossessed' },
      ]);
      const em2 = item.fork();
      const again = await em2.findOneOrFail(OrmMikroormBook, book.id);
      again.title = 'The Left Hand';
      await em2.flush();
      testMatch.same(
        (await item.lookups(OrmMikroormBook, { query: 'left' })).items.map((p) => p.id),
        [String(book.id)],
      );
      await em2.remove(again).flush();
      testMatch.same((await item.lookups(OrmMikroormBook, { query: 'left' })).items, []);
      assert.equal(await item.reindex(OrmMikroormAuthor), 1);
      await connection.execute(drop);
      await host.close();
      await assert.doesNotReject(database.ping());
    } finally {
      await database.close();
    }
  });

  test('[orm-t94] opens a connection of its own and closes it', async () => {
    const item = OrmMikroorm.create()
      .configure('postgres', options)
      .entities(OrmMikroormBook, OrmMikroormAuthor)
      .attach();
    const host = new OrmMikroormHost();
    await host.resolve();
    assert.equal(item.isOwned, true);
    testMatch.same(await item.fork().getConnection().execute('SELECT 1 AS one'), [{ one: 1 }]);
    const database = item.database;
    await host.close();
    await assert.rejects(database.ping());
  });

  test('[orm-t95] a failure of the search engine never fails the flush', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmMikroorm.create()
      .configure('postgres', options)
      .entities(OrmMikroormBook, OrmMikroormAuthor)
      .search()
      .attach();
    const host = new OrmMikroormHost();
    await host.resolve();
    const connection = item.fork().getConnection();
    const drop = 'DROP TABLE IF EXISTS orm_mikroorm_book, orm_mikroorm_author CASCADE';
    try {
      await connection.execute(drop);
      await connection.execute(await item.native.schema.getCreateSchemaSQL({ wrap: false }));
      vi.spyOn(engine, 'upsert').mockRejectedValue(new Error('engine down'));
      const em = item.fork();
      const author = em.create(OrmMikroormAuthor, { name: 'While down' });
      await em.flush();
      assert.equal(await item.fork().count(OrmMikroormAuthor, { id: author.id }), 1);
    } finally {
      vi.restoreAllMocks();
      await connection.execute(drop);
      await host.close();
    }
  });
});
