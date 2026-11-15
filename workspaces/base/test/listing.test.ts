import { afterEach, describe, expect, it } from 'vitest';
import { Field } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { InPair, OrmListing, ormSearchEngines, Search, SearchIndex } from '@leyyo/orm';
import { SearchMemory, searches } from '@leyyo/search';

@SearchIndex('notes')
class Note {
  @Field('text') id!: string;
  @Field('text') @InPair() @Search('high') title!: string;
  @Field("'draft' | 'sent'") @InPair('color') @Search('middle') status!: 'draft' | 'sent';
  @Field('integer') @Search('middle') score!: number;
  @Field('List<text>') @Search('middle', { type: 'keyword' }) tags!: string[];
  @Field('date') @Search('middle') at!: Date;
  @Field('text | null') @InPair('icon') icon!: string | null;
}

class Bad {
  @Field('text') id!: string;
  @Field('unknown') @Search('middle') extra!: unknown;
}

class Plain {
  @Field('text') id!: string;
}

const NOTES: [Note, Note, Note] = [
  {
    id: 'n1',
    title: 'Apple pie',
    status: 'draft',
    score: 3,
    tags: ['food'],
    at: new Date(0),
    icon: null,
  },
  {
    id: 'n2',
    title: 'Banana bread',
    status: 'sent',
    score: 5,
    tags: ['food'],
    at: new Date(1),
    icon: 'cake',
  },
  {
    id: 'n3',
    title: 'Car repair',
    status: 'sent',
    score: 1,
    tags: ['car'],
    at: new Date(2),
    icon: '',
  },
];

/** The rows of the tests, read from NOTES. */
const rows = {
  byIds: (ids: readonly string[]) =>
    Promise.resolve(NOTES.filter((n) => ids.includes(n.id)).reverse()),
  page: (offset: number, limit: number) =>
    Promise.resolve({ rows: NOTES.slice(offset, offset + limit), total: NOTES.length }),
};

afterEach(() => {
  searches.$testReset();
});

/** A memory engine, open. */
const memoryEngine = async (): Promise<SearchMemory> => {
  const engine = SearchMemory.create().configure({}).attach();
  await engine.connect();
  return engine;
};

describe('[4.1] pairs', () => {
  const listing = new OrmListing(Note, rows);

  it('[4.1.1] builds the pair of a row from its @InPair fields', () => {
    expect(listing.pair(NOTES[1])).toEqual({
      id: 'n2',
      name: 'Banana bread',
      color: 'sent',
      icon: 'cake',
    });
    expect(new OrmListing(Plain, rows).pair(NOTES[0])).toEqual({ id: 'n1', name: 'n1' });
  });

  it('[4.1.2] pages the pairs without a query and corrects the page', async () => {
    const page = await listing.pairs({ offset: 1, limit: 500 });
    expect(page.pagination).toEqual({ limit: 100, offset: 1, total: 3 });
    expect(page.items.map((p) => p.id)).toEqual(['n2', 'n3']);
  });

  it('[4.1.3] gives the pairs of ids in their order', async () => {
    expect((await listing.pairsOf(['n3', 'x', 'n1'])).map((p) => p.id)).toEqual(['n3', 'n1']);
  });

  it('[4.1.4] a query needs a search index', async () => {
    await expect(listing.pairs({ query: 'pie' })).rejects.toMatchObject({
      code: 'leyyo.orm.no-search',
    });
  });
  it('[4.1.5] pairs from the database reach every row; only a search stops at its window', async () => {
    const asked: number[] = [];
    const many = new OrmListing(Note, {
      byIds: rows.byIds,
      page: (offset: number, limit: number) => {
        asked.push(offset);
        return Promise.resolve({ rows: NOTES.slice(0, Math.min(limit, 1)), total: 5000 });
      },
    });
    const page = await many.pairs({ offset: 4000, limit: 10 });
    expect(page.pagination).toEqual({ limit: 10, offset: 4000, total: 5000 });
    expect(asked).toEqual([4000]);
    const engine = await memoryEngine();
    await many.attachSearch(engine);
    const found = await many.pairs({ query: 'pie', offset: 4000, limit: 10 });
    expect(found.pagination.offset).toBe(990);
  });
});

describe('[4.2] search', () => {
  it('[4.2.1] builds the specs and the documents of the @Search fields and the other texts', () => {
    const listing = new OrmListing(Note, rows);
    expect(listing.index).toBe('notes');
    expect(listing.spec()).toEqual({
      fields: {
        title: { type: 'text' },
        status: { type: 'keyword' },
        score: { type: 'number' },
        tags: { type: 'keyword', isArray: true },
        at: { type: 'date' },
        low: { type: 'text', isArray: true },
      },
    });
    expect(listing.suggestSpec()).toEqual({ fields: { title: { type: 'text' } } });
    expect(listing.suggestDocument(NOTES[1])).toEqual({ id: 'n2', title: 'Banana bread' });
    expect(listing.document(NOTES[0])).toEqual({
      id: 'n1',
      title: 'Apple pie',
      status: 'draft',
      score: 3,
      tags: ['food'],
      at: '1970-01-01T00:00:00.000Z',
    });
    expect(new OrmListing(Plain, rows).index).toBeUndefined();
  });

  it('[4.2.2] refuses a @Search field no search type holds', () => {
    expect(testTool.codeOf(() => new OrmListing(Bad, rows))).toBe('leyyo.orm.search-type');
  });

  it('[4.2.3] indexes, searches, removes and reindexes in an engine', async () => {
    await memoryEngine();
    const listing = new OrmListing(Note, rows);
    await listing.attachSearch(await ormSearchEngines.resolve('main'));
    await listing.indexRows(NOTES);
    const found = await listing.pairs({ query: 'bread' });
    expect(found.items.map((p) => p.name)).toEqual(['Banana bread']);
    expect(found.pagination.total).toBe(1);
    const sent = await listing.search({
      where: [{ name: 'status', op: 'eq', values: ['sent'] }],
      orderBy: [{ name: 'score', direction: 'desc' }],
    });
    expect(sent.items.map((n) => n.id)).toEqual(['n2', 'n3']);
    await listing.removeIds(['n2']);
    expect((await listing.search({ query: 'bread' })).items).toEqual([]);
    expect(await listing.reindex(2)).toBe(3);
    expect((await listing.search({ query: 'bread' })).items.map((n) => n.id)).toEqual(['n2']);
  });

  it('[4.2.4] an engine is used as it is, an unknown name fails', async () => {
    const engine = await memoryEngine();
    expect(await ormSearchEngines.resolve(engine)).toBe(engine);
    await expect(ormSearchEngines.resolve('none')).rejects.toMatchObject({
      code: 'leyyo.search.not-found',
    });
  });

  it('[4.2.5] the pair search looks at high and middle texts, a search at every text', async () => {
    await memoryEngine();
    const listing = new OrmListing(Note, rows);
    await listing.attachSearch(await ormSearchEngines.resolve('main'));
    await listing.indexRows(NOTES);
    expect((await listing.search({ query: 'cake' })).items.map((n) => n.id)).toEqual(['n2']);
    expect((await listing.pairs({ query: 'cake' })).items).toEqual([]);
  });

  it('[4.2.6] takes a model described without a class', () => {
    const listing = new OrmListing(
      {
        name: 'OrderLine',
        pair: { name: 'title' },
        search: { title: 'high', tags: { level: 'middle', type: 'keyword', isArray: true } },
        low: ['note'],
      },
      rows,
    );
    expect(listing.index).toBe('order_line');
    expect(listing.spec()).toEqual({
      fields: {
        title: { type: 'text' },
        tags: { type: 'keyword', isArray: true },
        low: { type: 'text', isArray: true },
      },
    });
    expect(listing.pair(NOTES[0])).toEqual({ id: 'n1', name: 'Apple pie' });
    expect(
      () =>
        new OrmListing(
          { name: 'Bad', search: { at: { level: 'high', type: 'date', isArray: true } } },
          rows,
        ),
    ).toThrow(/only text, keyword and number/);
  });
});

class Counted {
  @Field('integer') id!: number;
  @Field('text') @InPair() title!: string;
}

/** Rows that record the ids they were asked for and know none. */
const asked = (): { ids: string[][]; rows: typeof rows } => {
  const ids: string[][] = [];
  return {
    ids,
    rows: {
      byIds: (given: readonly string[]) => {
        ids.push([...given]);
        return Promise.resolve([]);
      },
      page: rows.page,
    },
  };
};

describe('[4.3] ids of pairs', () => {
  it('[4.3.1] ids a number key cannot hold never reach the rows', async () => {
    const { ids, rows: counted } = asked();
    const listing = new OrmListing<object>(Counted, counted);
    expect(
      await listing.pairsOf(['7', 'abc', '1.5', '', '1e3', '007', '-3', '9007199254740993']),
    ).toEqual([]);
    expect(ids).toEqual([['7', '-3']]);
    expect(await listing.pairsOf(['x', 'NaN'])).toEqual([]);
    expect(ids).toHaveLength(1);
  });

  it('[4.3.2] the id type of a description or of an adapter is checked the same way', async () => {
    const check = async (
      idType: 'string' | 'bigint' | 'uuid' | 'object-id',
      given: string[],
      expected: string[],
    ): Promise<void> => {
      const { ids, rows: some } = asked();
      await new OrmListing<object>({ name: 'Thing' }, some, 'id', idType).pairsOf(given);
      expect(ids.flat(), idType).toEqual(expected);
    };
    await check('string', ['a', 'b'], ['a', 'b']);
    await check('bigint', ['12345678901234567890', '1n', 'x'], ['12345678901234567890']);
    await check(
      'uuid',
      ['0b0c4a9e-6f43-4e6b-9a0e-2b7f5d1c3e4a', 'not-a-uuid'],
      ['0b0c4a9e-6f43-4e6b-9a0e-2b7f5d1c3e4a'],
    );
    await check(
      'object-id',
      ['65a1b2c3d4e5f6a7b8c9d0e1', '65a1b2c3', 'zza1b2c3d4e5f6a7b8c9d0e1'],
      ['65a1b2c3d4e5f6a7b8c9d0e1'],
    );
    expect(OrmListing.idTypeOf(Counted, 'id')).toBe('number');
    expect(OrmListing.idTypeOf(Note, 'id')).toBe('string');
  });

  it('[4.3.3] an id is handed to the key as its type takes it', () => {
    expect(OrmListing.idValueOf('7', 'number')).toBe(7);
    expect(OrmListing.idValueOf('9007199254740993', 'bigint')).toBe(9007199254740993n);
    expect(OrmListing.idValueOf('a1', 'string')).toBe('a1');
    expect(OrmListing.idValueOf('a1', undefined)).toBe('a1');
  });
});
