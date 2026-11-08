import { afterEach, describe, expect, it } from 'vitest';
import { Field, type DeveloperError } from '@leyyo/core';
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
    let error: DeveloperError | undefined;
    try {
      new OrmListing(Bad, rows);
    } catch (e) {
      error = e as DeveloperError;
    }
    expect(error?.code).toBe('leyyo.orm.search-type');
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
