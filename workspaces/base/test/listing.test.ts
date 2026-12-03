import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, Field, Logger, Pii, Secret, type HookSet } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { InLookup, OrmListing, ormSearchEngines, Search, SearchIndex } from '@leyyo/orm';
import {
  SearchHost,
  SearchMemory,
  SearchMemorySetup,
  SearchUnavailableError,
  searches,
  type SearchHook,
  type SearchOptions,
  type SearchSettings,
} from '@leyyo/search';

@SearchIndex('notes')
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup()
  @Search('high')
  title!: string;
  @Field("'draft' | 'sent'")
  @InLookup('color')
  @Search('middle')
  status!: 'draft' | 'sent';
  @Field('leyyo.core.Integer')
  @Search('middle')
  score!: number;
  @Field('List<leyyo.core.PlainText>')
  @Search('middle', { type: 'keyword' })
  tags!: string[];
  @Field('date')
  @Search('middle')
  at!: Date;
  @Field('leyyo.core.PlainText | null')
  @InLookup('icon')
  icon!: string | null;
}

class Bad {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('unknown')
  @Search('middle')
  extra!: unknown;
}

class Plain {
  @Field('leyyo.core.PlainText')
  id!: string;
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

describe('lookups', () => {
  const listing = new OrmListing(Note, rows);

  test('[orm-t20] builds the lookup of a row from its @InLookup fields', () => {
    testMatch.same(listing.lookup(NOTES[1]), {
      id: 'n2',
      name: 'Banana bread',
      color: 'sent',
      icon: 'cake',
    });
    testMatch.same(new OrmListing(Plain, rows).lookup(NOTES[0]), { id: 'n1', name: 'n1' });
  });

  test('[orm-t21] pages the lookups without a query and corrects the page', async () => {
    const page = await listing.lookups({ offset: 1, limit: 500 });
    testMatch.same(page.pagination, { limit: 100, offset: 1, total: 3 });
    testMatch.same(
      page.items.map((p) => p.id),
      ['n2', 'n3'],
    );
  });

  test('[orm-t22] gives the lookups of ids in their order', async () => {
    testMatch.same(
      (await listing.lookupsOf(['n3', 'x', 'n1'])).map((p) => p.id),
      ['n3', 'n1'],
    );
  });

  test('[orm-t23] a query needs a search index', async () => {
    await assert.rejects(
      listing.lookups({ query: 'pie' }),
      testMatch.error({
        code: 'leyyo.orm.no-search',
      }),
    );
  });
  test('[orm-t24] lookups from the database reach every row; only a search stops at its window', async () => {
    const asked: number[] = [];
    const many = new OrmListing(Note, {
      byIds: rows.byIds,
      page: (offset: number, limit: number) => {
        asked.push(offset);
        return Promise.resolve({ rows: NOTES.slice(0, Math.min(limit, 1)), total: 5000 });
      },
    });
    const page = await many.lookups({ offset: 4000, limit: 10 });
    testMatch.same(page.pagination, { limit: 10, offset: 4000, total: 5000 });
    testMatch.same(asked, [4000]);
    const engine = await memoryEngine();
    await many.attachSearch(engine);
    const found = await many.lookups({ query: 'pie', offset: 4000, limit: 10 });
    assert.equal(found.pagination.offset, 990);
  });
});

describe('search', () => {
  test('[orm-t25] builds the specs and the documents of the @Search fields and the other texts', () => {
    const listing = new OrmListing(Note, rows);
    assert.equal(listing.index, 'notes');
    testMatch.same(listing.spec(), {
      fields: {
        title: { type: 'text' },
        status: { type: 'keyword' },
        score: { type: 'number' },
        tags: { type: 'keyword', isArray: true },
        at: { type: 'date' },
        low: { type: 'text', isArray: true },
      },
    });
    testMatch.same(listing.suggestSpec(), { fields: { title: { type: 'text' } } });
    testMatch.same(listing.suggestDocument(NOTES[1]), { id: 'n2', title: 'Banana bread' });
    testMatch.same(listing.document(NOTES[0]), {
      id: 'n1',
      title: 'Apple pie',
      status: 'draft',
      score: 3,
      tags: ['food'],
      at: '1970-01-01T00:00:00.000Z',
    });
    assert.equal(new OrmListing(Plain, rows).index, undefined);
  });

  test('[orm-t202] a @Secret field never reaches the index, a @Pii one only as a @Search field', async () => {
    class Patient {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      @Search('high')
      ward!: string;
      @Field('leyyo.core.PlainText')
      @Pii()
      name!: string;
      @Field('leyyo.core.PlainText')
      @Pii()
      @Search('middle')
      nickname!: string;
      @Field('leyyo.core.PlainText')
      @Secret()
      pin!: string;
      @Field('leyyo.core.PlainText')
      @Secret()
      @Search('middle')
      token!: string;
      @Field('leyyo.core.PlainText')
      note!: string;
    }
    const row: Patient = {
      id: 'p1',
      ward: 'B',
      name: 'Ada Corvelli',
      nickname: 'ace',
      pin: 'pin-48213',
      token: 'tk-99172',
      note: 'calm',
    };
    const listing = new OrmListing(Patient, {
      byIds: () => Promise.resolve([row]),
      page: () => Promise.resolve({ rows: [row], total: 1 }),
    });
    testMatch.same(Object.keys(listing.spec().fields).sort(), ['low', 'nickname', 'ward']);
    testMatch.same(listing.document(row), {
      id: 'p1',
      ward: 'B',
      nickname: 'ace',
      low: ['calm'],
    });
    const engine = await memoryEngine();
    await listing.attachSearch(engine);
    await listing.indexRows([row]);
    const written = JSON.stringify([listing.document(row), listing.suggestDocument(row)]);
    for (const value of ['Ada Corvelli', 'pin-48213', 'tk-99172']) {
      assert.equal(written.includes(value), false, written);
    }
  });

  test('[orm-t213] keepIndexed logs a failure of the engine and never throws it to the writer', async () => {
    const error = vi.fn<(message: string, reason: unknown, fields: object) => void>();
    vi.spyOn(
      Logger.prototype as unknown as Record<'error', unknown>,
      'error',
      'get',
    ).mockReturnValue(error);
    const listing = new OrmListing(Note, rows);
    const down = new Error('engine down');
    try {
      await assert.doesNotReject(listing.keepIndexed(() => Promise.reject(down)));
    } finally {
      vi.restoreAllMocks();
    }
    assert.equal(error.mock.calls.length, 1);
    const [message, reason, fields] = error.mock.calls[0] ?? [];
    assert.equal(message, 'The search index missed a write; reindex it');
    assert.equal(reason, down);
    testMatch.same(fields, { index: 'notes' });
  });

  test('[orm-t26] refuses a @Search field no search type holds', () => {
    assert.equal(
      testTool.codeOf(() => new OrmListing(Bad, rows)),
      'leyyo.orm.search-type',
    );
  });

  test('[orm-t27] indexes, searches, removes and reindexes in an engine', async () => {
    await memoryEngine();
    const listing = new OrmListing(Note, rows);
    await listing.attachSearch(await ormSearchEngines.resolve('main'));
    await listing.indexRows(NOTES);
    const found = await listing.lookups({ query: 'bread' });
    testMatch.same(
      found.items.map((p) => p.name),
      ['Banana bread'],
    );
    assert.equal(found.pagination.total, 1);
    const sent = await listing.search({
      where: [{ name: 'status', op: 'eq', values: ['sent'] }],
      orderBy: [{ name: 'score', direction: 'desc' }],
    });
    testMatch.same(
      sent.items.map((n) => n.id),
      ['n2', 'n3'],
    );
    await listing.removeIds(['n2']);
    testMatch.same((await listing.search({ query: 'bread' })).items, []);
    assert.equal(await listing.reindex(2), 3);
    testMatch.same(
      (await listing.search({ query: 'bread' })).items.map((n) => n.id),
      ['n2'],
    );
  });

  test('[orm-t28] an engine is used as it is, an unknown name fails', async () => {
    const engine = await memoryEngine();
    assert.equal(await ormSearchEngines.resolve(engine), engine);
    await assert.rejects(
      ormSearchEngines.resolve('none'),
      testMatch.error({
        code: 'leyyo.search.not-found',
      }),
    );
  });

  test('[orm-t29] the lookup search looks at high and middle texts, a search at every text', async () => {
    await memoryEngine();
    const listing = new OrmListing(Note, rows);
    await listing.attachSearch(await ormSearchEngines.resolve('main'));
    await listing.indexRows(NOTES);
    testMatch.same(
      (await listing.search({ query: 'cake' })).items.map((n) => n.id),
      ['n2'],
    );
    testMatch.same((await listing.lookups({ query: 'cake' })).items, []);
  });

  test('[orm-t30] takes a model described without a class', () => {
    const listing = new OrmListing(
      {
        name: 'OrderLine',
        lookup: { name: 'title' },
        search: { title: 'high', tags: { level: 'middle', type: 'keyword', isArray: true } },
        low: ['note'],
      },
      rows,
    );
    assert.equal(listing.index, 'order_line');
    testMatch.same(listing.spec(), {
      fields: {
        title: { type: 'text' },
        tags: { type: 'keyword', isArray: true },
        low: { type: 'text', isArray: true },
      },
    });
    testMatch.same(listing.lookup(NOTES[0]), { id: 'n1', name: 'Apple pie' });
    assert.throws(
      () =>
        new OrmListing(
          { name: 'Bad', search: { at: { level: 'high', type: 'date', isArray: true } } },
          rows,
        ),
      { message: /only text, keyword and number/ },
    );
  });
});

class Counted {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  @InLookup()
  title!: string;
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

describe('ids of lookups', () => {
  test('[orm-t31] ids a number key cannot hold never reach the rows', async () => {
    const { ids, rows: counted } = asked();
    const listing = new OrmListing<object>(Counted, counted);
    testMatch.same(
      await listing.lookupsOf(['7', 'abc', '1.5', '', '1e3', '007', '-3', '9007199254740993']),
      [],
    );
    testMatch.same(ids, [['7', '-3']]);
    testMatch.same(await listing.lookupsOf(['x', 'NaN']), []);
    assert.equal(ids.length, 1);
  });

  test('[orm-t32] the id type of a description or of an adapter is checked the same way', async () => {
    const check = async (
      idType: 'string' | 'bigint' | 'uuid' | 'object-id',
      given: string[],
      expected: string[],
    ): Promise<void> => {
      const { ids, rows: some } = asked();
      await new OrmListing<object>({ name: 'Thing' }, some, 'id', idType).lookupsOf(given);
      testMatch.same(ids.flat(), expected, idType);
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
    assert.equal(OrmListing.idTypeOf(Counted, 'id'), 'number');
    assert.equal(OrmListing.idTypeOf(Note, 'id'), 'string');
  });

  test('[orm-t33] an id is handed to the key as its type takes it', () => {
    assert.equal(OrmListing.idValueOf('7', 'number'), 7);
    assert.equal(OrmListing.idValueOf('9007199254740993', 'bigint'), 9007199254740993n);
    assert.equal(OrmListing.idValueOf('a1', 'string'), 'a1');
    assert.equal(OrmListing.idValueOf('a1', undefined), 'a1');
  });
});

/** A memory engine whose open fails while `FlakyMemory.isDown`: a server that is down. */
class FlakyMemory extends SearchMemory {
  static isDown = false;

  static override create(name?: string): SearchMemorySetup {
    return new SearchMemorySetup(
      name,
      (settings, n, _library, hooks) => new FlakyMemory(n, settings, hooks),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchOptions, SearchOptions>,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super(name, settings, hooks);
  }

  protected override open(): ReturnType<SearchMemory['open']> {
    return FlakyMemory.isDown
      ? Promise.reject(new SearchUnavailableError({ engine: this.name, op: 'connect' }))
      : super.open();
  }
}

describe('an optional search engine down at start', () => {
  afterEach(() => {
    vi.useRealTimers();
    FlakyMemory.isDown = false;
    connections.$testReset();
    config.$testReset();
  });

  test('[orm-t203] attaching the search stops nothing; the indexes are made when the engine is back, and the search works', async () => {
    vi.useFakeTimers();
    config.load({ sources: [testTool.source()] });
    FlakyMemory.isDown = true;
    const engine = FlakyMemory.create().configure({}).optional().attach();
    const host = new SearchHost();
    try {
      await host.connect();
      const connection = connections.find('search', 'main');
      assert.equal(connection?.isUp, false);
      const listing = new OrmListing(Note, rows);
      await listing.attachSearch(engine);
      assert.equal(listing.engine, engine);
      await assert.rejects(listing.search({ query: 'apple' }), SearchUnavailableError);
      FlakyMemory.isDown = false;
      await vi.advanceTimersByTimeAsync(1000);
      assert.equal(connection.isUp, true);
      // The listener of the return made the indexes.
      assert.equal(connection.isRestoring, false);
      testMatch.same([...engine.native.keys()].sort(), ['notes', 'notes_suggest']);
      vi.useRealTimers();
      await listing.indexRows(NOTES);
      const found = await listing.search({ query: 'apple' });
      testMatch.same(
        found.items.map((n) => n.id),
        ['n1'],
      );
    } finally {
      await host.close();
    }
  });
});
