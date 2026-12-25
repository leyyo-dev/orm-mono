import { createServer, type AddressInfo } from 'node:net';
import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  connections,
  envSource,
  Field,
  Injectable,
  ServiceUnavailableError,
  type DeveloperError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  DocumentExistsError,
  documents,
  DocumentTimeoutError,
  DocumentUnavailableError,
  DocumentHost,
} from '@leyyo/document';
import {
  DocumentMongodb,
  DocumentMongodbConfig,
  type DocumentMongodbOptions,
} from '@leyyo/document-mongodb';
import {
  Index,
  InjectMongoose,
  mongoose,
  MongooseModel,
  mongooseSchemas,
  mongooses,
  OrmMongoose,
  OrmMongooseHost,
  ormMongooseMetrics,
  Prop,
  Ref,
} from '@leyyo/orm-mongoose';
import { InLookup, Search } from '@leyyo/orm';
import { Max, MaxLength, Min } from '@leyyo/rule-validator';
import { SearchMemory, searches } from '@leyyo/search';
import { vitestKit } from '@leyyo/test/vitest';
import { infraReset, metricsRecorder } from '../../../test/support.ts';

class Address {
  @Field('leyyo.core.PlainText')
  @Index()
  city!: string;
}

@MongooseModel('orm_mongoose_authors')
class Author {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @MaxLength(50)
  @Index({ isUnique: true })
  name!: string;

  get label(): string {
    return `@${this.name}`;
  }
}

@MongooseModel('orm_mongoose_notes', { schema: { timestamps: true } })
@Index({ fields: { status: 1, score: -1 } })
class Note {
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
  @Prop({ default: null })
  body!: string | null;
  @Field('List<leyyo.core.PlainText>')
  tags!: string[];
  @Field(Address)
  address!: Address;
  @Field('leyyo.core.PlainText')
  @Ref(() => Author)
  author!: string;

  static byStatus(this: mongoose.Model<Note>, status: Note['status']) {
    return this.find({ status });
  }
}

@MongooseModel('orm_mongoose_memos')
class Memo {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup()
  @Search('high')
  title!: string;
  @Field("'low' | 'high'")
  @Search('middle')
  level!: 'low' | 'high';
}

class Plain {
  @Field('leyyo.core.PlainText')
  name!: string;
}

const OPTIONS: DocumentMongodbOptions = { url: 'mongodb://localhost:1', database: 'x' };

afterEach(() => {
  mongooses.$testReset();
  documents.$testReset();
  searches.$testReset();
  ormMongooseMetrics.$testReset();
  infraReset();
});

describe('schema', () => {
  test('[orm-t291] an open given up by its signal fails at once', async () => {
    const server = createServer(() => undefined);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    const item = OrmMongoose.create('silent')
      .configure({ url: `mongodb://127.0.0.1:${String(port)}`, database: 'leyyo' })
      .models(Author)
      .attach();
    const controller = new AbortController();
    const startedAt = Date.now();
    const opening = testTool.rejectionOf(item.resolve(controller.signal));
    await testTool.settle(100);
    controller.abort();
    await opening;
    assert.ok(Date.now() - startedAt < 1_000);
    await item.close();
    server.close();
  });

  test('[orm-t97] builds the paths of the fields with the limits of their validators', () => {
    const schema = mongooseSchemas.of(Note);
    testMatch.like(schema.path('title').options, { required: true, maxlength: 20 });
    testMatch.like(schema.path('score').options, { type: Number, min: 0, max: 10 });
    testMatch.like(schema.path('status').options, { enum: ['draft', 'sent'] });
    testMatch.like(schema.path('body').options, { default: null });
    assert.equal(schema.path('body').options['required'], undefined);
    assert.equal(schema.path('tags').instance, 'Array');
    assert.equal(schema.path('address.city').instance, 'String');
    testMatch.like(schema.path('author').options, { ref: 'Author' });
    assert.equal(schema.get('collection'), 'orm_mongoose_notes');
    assert.equal(schema.get('timestamps'), true);
  });

  test('[orm-t98] adds the indexes, leaves out id and loads the class', () => {
    testMatch.same(
      mongooseSchemas.of(Note).indexes(),
      testMatch.someOf([[{ status: 1, score: -1 }, {}]]),
    );
    const author = mongooseSchemas.of(Author);
    testMatch.same(author.indexes(), [[{ name: 1 }, { unique: true }]]);
    assert.equal(author.path('id'), undefined);
    assert.ok(Object.keys(author.virtuals).includes('label'));
    assert.ok(Object.keys(mongooseSchemas.of(Note).statics).includes('byStatus'));
  });

  test('[orm-t99] a class without @MongooseModel is refused', () => {
    assert.equal(
      testTool.codeOf(() => mongooseSchemas.of(Plain)),
      'leyyo.orm.mongoose.not-a-model',
    );
  });

  test('[orm-t100] reads the indexes of embedded classes under their path', () => {
    testMatch.same(
      mongooseSchemas.of(Note).indexes(),
      testMatch.someOf([[{ 'address.city': 1 }, {}]]),
    );
  });
});

describe('setup', () => {
  test('[orm-t101] attaches an instance with its models, main by default', () => {
    const main = OrmMongoose.create().configure(OPTIONS).models(Note, Author).attach();
    assert.equal(main.name, 'main');
    assert.equal(mongooses.get(), main);
    assert.equal(
      testTool.codeOf(() => main.store),
      'leyyo.orm.not-resolved',
    );
  });

  test('[orm-t102] needs .configure(...) and models, each once', () => {
    testMatch.like(
      (testTool.errorOf(() => OrmMongoose.create().models(Note).attach()) as DeveloperError).params,
      {
        method: 'configure',
      },
    );
    mongooses.$testReset();
    assert.equal(
      testTool.codeOf(() => OrmMongoose.create('empty').models()),
      'leyyo.orm.mongoose.no-models',
    );
    const setup = OrmMongoose.create('twice').models(Note);
    assert.equal(
      testTool.codeOf(() => setup.models(Author)),
      'leyyo.orm.repeated-option',
    );
  });

  test('[orm-t103] a model class is checked at attach', () => {
    assert.equal(
      testTool.codeOf(() => OrmMongoose.create().configure(OPTIONS).models(Plain).attach()),
      'leyyo.orm.mongoose.not-a-model',
    );
  });

  test('[orm-t104] @InjectMongoose reads the pool on every access', () => {
    @Injectable()
    class Notes {
      @InjectMongoose('notes')
      accessor db!: OrmMongoose;
    }
    const notes = new Notes();
    assert.equal(
      testTool.codeOf(() => notes.db),
      'leyyo.orm.not-found',
    );
    const item = OrmMongoose.create('notes').configure(OPTIONS).models(Note).attach();
    assert.equal(notes.db, item);
  });

  test('[orm-t105] a network timeout fails the call only (504); a lost connection is unavailable (503)', () => {
    const item = OrmMongoose.create().configure(OPTIONS).models(Note).attach();
    const failure = (name: string): Error => Object.assign(new Error(name), { name });
    assert.ok(item.mapError(failure('MongoNetworkTimeoutError')) instanceof DocumentTimeoutError);
    assert.ok(item.mapError(failure('MongoNetworkError')) instanceof DocumentUnavailableError);
  });

  test('[orm-t192] the errors of MongoDB get the params their messages need, no placeholder left', () => {
    const item = OrmMongoose.create('shop').configure(OPTIONS).models(Note).attach();
    const taken = Object.assign(
      new Error(
        'E11000 duplicate key error collection: shop.notes index: title_1 dup key: { title: "x" }',
      ),
      { name: 'MongoServerError', code: 11000, keyValue: { title: 'x' } },
    );
    const exists = item.mapError(taken, 'save');
    assert.ok(exists instanceof DocumentExistsError);
    testMatch.like(exists.params, {
      connection: 'shop',
      driver: 'mongoose',
      op: 'save',
      collection: 'notes',
      key: 'title',
    });
    const failure = (name: string): Error => Object.assign(new Error(name), { name });
    const errors = [
      exists,
      item.mapError(failure('MongoNetworkTimeoutError')),
      item.mapError(failure('MongoServerSelectionError')),
    ] as Error[];
    for (const { message } of errors) {
      assert.ok(!message.includes('{{'), message);
      assert.ok(message.includes('shop') || message.includes('notes'), message);
    }
  });

  test('[orm-t106] a second resolve while one runs opens one store; a close during it closes that one', async () => {
    let opened = 0;
    let finish: () => void = () => undefined;
    vi.spyOn(DocumentMongodb.prototype, 'connect').mockImplementation(() => {
      opened += 1;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const close = vi.spyOn(DocumentMongodb.prototype, 'close').mockResolvedValue();
    try {
      const item = OrmMongoose.create().configure(OPTIONS).models(Note).attach();
      const first = item.resolve();
      const second = item.resolve();
      const closing = item.close();
      await testTool.settle(10);
      finish();
      await Promise.all([first, second, closing]);
      assert.equal(opened, 1);
      assert.equal(close.mock.calls.length, 1);
      assert.equal(
        testTool.codeOf(() => item.store),
        'leyyo.orm.not-resolved',
      );
    } finally {
      vi.restoreAllMocks();
    }
  });

  test('[orm-t199] opens a shared attached store that is not open yet and leaves it to its host', async () => {
    const shared = DocumentMongodb.create().configure(OPTIONS).attach();
    const opened: unknown[] = [];
    vi.spyOn(DocumentMongodb.prototype, 'connect').mockImplementation(function (
      this: DocumentMongodb,
    ) {
      opened.push(this);
      return Promise.resolve();
    });
    const close = vi.spyOn(DocumentMongodb.prototype, 'close').mockResolvedValue();
    try {
      const item = OrmMongoose.create().configure(OPTIONS).models(Note).attach();
      await item.resolve();
      assert.equal(item.isOwned, false);
      assert.equal(item.store, shared);
      assert.deepEqual(opened, [shared]);
      await item.close();
      assert.equal(close.mock.calls.length, 0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test('[orm-t305] an optional shared store that is down does not stop the instance', async () => {
    const shared = DocumentMongodb.create().configure(OPTIONS).optional().attach();
    const connect = vi
      .spyOn(DocumentMongodb.prototype, 'connect')
      .mockRejectedValue(new ServiceUnavailableError());
    const host = new DocumentHost();
    try {
      await host.connect();
      const item = OrmMongoose.create().configure(OPTIONS).models(Note).attach();
      assert.equal(await testTool.rejectionOf(item.resolve()), undefined);
      assert.equal(item.store, shared);
      await item.close();
    } finally {
      connect.mockRestore();
      await host.close();
      connections.$testReset();
    }
  });
});

// Runs against a real server when DOCUMENT_MONGODB_URL is set, with the other DOCUMENT_MONGODB_*
// keys of its config; skipped otherwise.
const isSet = testTool.envOf('DOCUMENT_MONGODB')['url'] !== undefined;

describe.skipIf(!isSet)('MongoDB server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-mongoose',
    target: 'MongoDB 8 (mongo:8)',
    kind: 'container',
  });
  let options: DocumentMongodbOptions;

  beforeAll(() => {
    config.load({ sources: [envSource()] });
    options = config.get(DocumentMongodbConfig);
  });

  /** Writes a note and its author, reads them back with populate, and removes them. */
  const roundTrip = async (item: OrmMongoose, title: string): Promise<string[]> => {
    const authors = item.model(Author);
    const notes = item.model(Note);
    const author = await authors.create({ name: `a-${title}-${String(Date.now())}` });
    const note = await notes.create({
      title,
      score: 3,
      status: 'draft',
      tags: ['x'],
      address: { city: 'Izmir' },
      author: author._id.toString(),
    });
    const found = await notes.findById(note._id).populate<{ author: Author }>('author').lean();
    await notes.deleteOne({ _id: note._id });
    await authors.deleteOne({ _id: author._id });
    return [found?.title ?? '', found?.author.name ?? ''];
  };

  test('[orm-t107] opens a store of its own and closes it', async () => {
    const item = OrmMongoose.create().configure(options).models(Note, Author).attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    assert.equal(item.isOwned, true);
    const [title, author] = await roundTrip(item, 'own');
    assert.equal(title, 'own');
    assert.match(author ?? '', /^a-own-/);
    const store = item.store;
    await host.close();
    assert.equal(store.isConnected, false);
  });

  test('[orm-t108] shares an attached store with the same parameters and leaves it open', async () => {
    const store = DocumentMongodb.create().configure(options).attach();
    await store.connect();
    try {
      const item = OrmMongoose.create().configure(options).models(Note, Author).attach();
      const host = new OrmMongooseHost();
      await host.resolve();
      assert.equal(item.isOwned, false);
      assert.equal(item.store, store);
      assert.equal((await roundTrip(item, 'shared'))[0], 'shared');
      await host.close();
      await assert.doesNotReject(store.ping());
    } finally {
      await store.close();
    }
  });

  test('[orm-t109] validates with the limits of the fields and runs the schema hook', async () => {
    const saved: string[] = [];
    const item = OrmMongoose.create()
      .configure(options)
      .models(Note, Author)
      .schema((schema, model) => {
        if (model === Note) {
          schema.pre('validate', function (this: { title: string }) {
            saved.push(this.title);
          });
        }
      })
      .attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    try {
      const notes = item.model(Note);
      await assert.rejects(
        notes.create({ title: 'x'.repeat(21), score: 11, status: 'draft', author: 'nope' }),
        mongoose.Error.ValidationError,
      );
      testMatch.same(saved, ['x'.repeat(21)]);
      assert.equal(
        testTool.codeOf(() => item.model('Missing')),
        'leyyo.orm.mongoose.unknown-model',
      );
    } finally {
      await host.close();
    }
  });

  test('[orm-t110] keeps the search index of a model current and answers lookups from it', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmMongoose.create().configure(options).models(Memo).search().attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    try {
      const memos = item.model(Memo);
      await memos.deleteMany({});
      const first = await memos.create({ title: 'Buy apples', level: 'low' });
      const second = await memos.create({ title: 'Fix the car', level: 'high' });
      const found = await item.lookups(Memo, { query: 'apples' });
      testMatch.same(found.items, [{ id: first.id, name: 'Buy apples' }]);
      testMatch.same(found.pagination, { limit: 20, offset: 0, total: 1 });
      const high = await item.search(Memo, {
        where: [{ name: 'level', op: 'eq', values: ['high'] }],
      });
      testMatch.same(
        high.items.map((d) => d.title),
        ['Fix the car'],
      );
      await memos.findOneAndUpdate({ _id: second._id }, { title: 'Fix the bike' }, { new: true });
      testMatch.same(
        (await item.lookups(Memo, { query: 'bike' })).items.map((p) => p.id),
        [second.id],
      );
      await second.deleteOne();
      testMatch.same((await item.lookups(Memo, { query: 'bike' })).items, []);
      testMatch.same(
        (await item.lookups(Memo)).items.map((p) => p.name),
        ['Buy apples'],
      );
      testMatch.same(await item.lookupsOf(Memo, [first.id]), [
        { id: first.id, name: 'Buy apples' },
      ]);
      assert.equal(await item.reindex(Memo), 1);
      await memos.deleteMany({});
    } finally {
      await host.close();
    }
  });

  test('[orm-t111] measures the operations of the models, failed ones too', async () => {
    const recorder = metricsRecorder();
    const item = OrmMongoose.create().configure(options).models(Memo).attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    try {
      const memos = item.model(Memo);
      const memo = await memos.create({ title: 'Measured', level: 'low' });
      await memos.findById(memo._id);
      await assert.rejects(memos.create({ title: 'Bad', level: 'nope' as 'low' }));
      await memos.deleteMany({});
    } finally {
      await host.close();
    }
    const prefix = 'mongoose_operations_total connection=main,model=Memo';
    testMatch.same(
      recorder.counted(),
      testMatch.someOf([
        `${prefix},operation=save,result=ok`,
        `${prefix},operation=findOne,result=ok`,
        `${prefix},operation=deleteMany,result=ok`,
      ]),
    );
  });

  test('[orm-t112] lookupsOf leaves out ids that are no ObjectId, instead of failing the query', async () => {
    const item = OrmMongoose.create().configure(options).models(Memo).attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    try {
      const memos = item.model(Memo);
      await memos.deleteMany({});
      const first = await memos.create({ title: 'Buy apples', level: 'low' });
      testMatch.same(await item.lookupsOf(Memo, ['abc', first.id, '']), [
        { id: first.id, name: 'Buy apples' },
      ]);
      await memos.deleteMany({});
    } finally {
      await host.close();
    }
  });

  test('[orm-t113] a taken unique key is DocumentExistsError, not the error 11000 of MongoDB', async () => {
    const item = OrmMongoose.create().configure(options).models(Author).attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    try {
      const authors = item.model(Author);
      await authors.init();
      const name = `dup-${String(Date.now())}`;
      await authors.create({ name });
      await assert.rejects(authors.create({ name }), DocumentExistsError);
      const taken = (await authors.create({ name }).catch((e: unknown) => e)) as Error;
      assert.ok(!taken.message.includes('{{'), taken.message);
      await authors.deleteMany({ name });
    } finally {
      await host.close();
    }
  });

  test('[orm-t114] a failure of the search engine never fails the write', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    const item = OrmMongoose.create().configure(options).models(Memo).search().attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    const memos = item.model(Memo);
    try {
      await memos.deleteMany({});
      vi.spyOn(engine, 'upsert').mockRejectedValue(new Error('engine down'));
      const memo = await memos.create({ title: 'While down', level: 'low' });
      assert.equal(await memos.countDocuments({ _id: memo._id }), 1);
    } finally {
      vi.restoreAllMocks();
      await memos.deleteMany({});
      await host.close();
    }
  });
});
