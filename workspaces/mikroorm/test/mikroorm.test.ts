import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, envSource, Field, Injectable } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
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
import { InPair, Search } from '@leyyo/orm';
import { MaxLength } from '@leyyo/rule-validator';
import { SearchMemory, searches } from '@leyyo/search';
import { sqls } from '@leyyo/sql';
import { SqlPostgres, SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';

@MikroormEntity('orm_mikroorm_author')
class OrmMikroormAuthor {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(50) @Index({ isUnique: true }) @InPair() @Search('high') name!: string;
  @Field('unknown | undefined') @OneToMany(() => OrmMikroormBook, 'author') books?: unknown;
}

@MikroormEntity('orm_mikroorm_book')
@Index({ fields: ['status', 'pages'] })
class OrmMikroormBook {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(80) @InPair() @Search('high') title!: string;
  @Field('integer') pages!: number;
  @Field("'draft' | 'out'") @Search('middle') status!: 'draft' | 'out';
  @Field('List<text>') tags!: string[];
  @Field('text | null') @Property({ default: null }) note!: string | null;
  @Field('unknown')
  @ManyToOne(() => OrmMikroormAuthor, { inverse: 'books', onDelete: 'CASCADE' })
  author!: OrmMikroormAuthor;
}

@MikroormEntity()
class NoKey {
  @Field('text') name!: string;
}

const OPTIONS: SqlPostgresOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

afterEach(() => {
  mikroorms.$testReset();
  sqls.$testReset();
  searches.$testReset();
});

describe('[2.1] entity schema', () => {
  it('[2.1.1] builds the properties, the relations and the indexes', () => {
    const meta = mikroormSchemas.metadata(OrmMikroormBook) as unknown as {
      tableName: string;
      properties: Record<string, Record<string, unknown>>;
      indexes: unknown[];
    };
    expect(meta.tableName).toBe('orm_mikroorm_book');
    expect(meta.properties['id']).toMatchObject({
      type: 'integer',
      primary: true,
      autoincrement: true,
    });
    expect(meta.properties['title']).toMatchObject({ type: 'string', length: 80 });
    expect(meta.properties['status']).toMatchObject({ enum: true, items: ['draft', 'out'] });
    expect(meta.properties['tags']).toMatchObject({ type: 'json' });
    expect(meta.properties['note']).toMatchObject({ type: 'text', nullable: true, default: null });
    expect(meta.properties['author']).toMatchObject({
      kind: 'm:1',
      inversedBy: 'books',
      deleteRule: 'cascade',
    });
    expect(meta.indexes).toEqual([{ properties: ['status', 'pages'] }]);
    const author = mikroormSchemas.metadata(OrmMikroormAuthor) as unknown as {
      properties: Record<string, Record<string, unknown>>;
      uniques: unknown[];
    };
    expect(author.properties['books']).toMatchObject({ kind: '1:m', mappedBy: 'author' });
    expect(author.uniques).toEqual([{ properties: ['name'] }]);
  });

  it('[2.1.2] refuses a class without a primary key', () => {
    expect(testTool.codeOf(() => mikroormSchemas.metadata(NoKey))).toBe(
      'leyyo.orm.mikroorm.no-primary-key',
    );
  });

  it('[2.1.3] takes the referential actions as SQL writes them, gives them to MikroORM in lower case', () => {
    @MikroormEntity()
    class OrmMikroormNote {
      @Field('integer') @PrimaryKey() id!: number;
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
    expect(meta.properties['author']).toMatchObject({ deleteRule: 'set null' });
    expect(meta.properties['editor']).toMatchObject({ deleteRule: 'no action' });
  });
});

describe('[2.2] setup', () => {
  it('[2.2.1] attaches an instance, checks its entities and is read through the pool', () => {
    const item = OrmMikroorm.create()
      .configure('postgres', OPTIONS)
      .entities(OrmMikroormBook, OrmMikroormAuthor)
      .attach();
    expect(mikroorms.get()).toBe(item);
    expect(testTool.codeOf(() => item.native)).toBe('leyyo.orm.not-resolved');
    mikroorms.$testReset();
    expect(
      testTool.codeOf(() =>
        OrmMikroorm.create().configure('postgres', OPTIONS).entities(NoKey).attach(),
      ),
    ).toBe('leyyo.orm.mikroorm.no-primary-key');
  });

  it('[2.2.2] @InjectMikroorm reads the pool on every access', () => {
    @Injectable()
    class Books {
      @InjectMikroorm('books') accessor db!: OrmMikroorm;
    }
    const books = new Books();
    expect(testTool.codeOf(() => books.db)).toBe('leyyo.orm.not-found');
    const item = OrmMikroorm.create('books')
      .configure('postgres', OPTIONS)
      .entities(OrmMikroormBook, OrmMikroormAuthor)
      .attach();
    expect(books.db).toBe(item);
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

  it('[2.3.1] shares an attached pool, writes, reads, searches, and leaves the pool open', async () => {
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
      expect(item.isOwned).toBe(false);
      expect(item.database).toBe(database);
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
      expect(found).toBeInstanceOf(OrmMikroormBook);
      expect(found).toMatchObject({
        title: 'The Dispossessed',
        tags: ['sf'],
        author: { name: 'Ursula' },
      });
      expect((await item.pairs(OrmMikroormBook, { query: 'dispossessed' })).items).toEqual([
        { id: String(book.id), name: 'The Dispossessed' },
      ]);
      const em2 = item.fork();
      const again = await em2.findOneOrFail(OrmMikroormBook, book.id);
      again.title = 'The Left Hand';
      await em2.flush();
      expect((await item.pairs(OrmMikroormBook, { query: 'left' })).items.map((p) => p.id)).toEqual(
        [String(book.id)],
      );
      await em2.remove(again).flush();
      expect((await item.pairs(OrmMikroormBook, { query: 'left' })).items).toEqual([]);
      expect(await item.reindex(OrmMikroormAuthor)).toBe(1);
      await connection.execute(drop);
      await host.close();
      await expect(database.ping()).resolves.toBeUndefined();
    } finally {
      await database.close();
    }
  });

  it('[2.3.2] opens a connection of its own and closes it', async () => {
    const item = OrmMikroorm.create()
      .configure('postgres', options)
      .entities(OrmMikroormBook, OrmMikroormAuthor)
      .attach();
    const host = new OrmMikroormHost();
    await host.resolve();
    expect(item.isOwned).toBe(true);
    expect(await item.fork().getConnection().execute('SELECT 1 AS one')).toEqual([{ one: 1 }]);
    const database = item.database;
    await host.close();
    await expect(database.ping()).rejects.toBeDefined();
  });

  it('[2.3.3] a failure of the search engine never fails the flush', async () => {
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
      expect(await item.fork().count(OrmMikroormAuthor, { id: author.id })).toBe(1);
    } finally {
      vi.restoreAllMocks();
      await connection.execute(drop);
      await host.close();
    }
  });
});
