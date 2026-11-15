import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, envSource, Field, Injectable, type DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { DocumentExistsError, documents } from '@leyyo/document';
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
import { InPair, Search } from '@leyyo/orm';
import { Max, MaxLength, Min } from '@leyyo/rule-validator';
import { SearchMemory, searches } from '@leyyo/search';
import { metricsRecorder } from '../../../test/support.ts';

class Address {
  @Field('text') @Index() city!: string;
}

@MongooseModel('orm_mongoose_authors')
class Author {
  @Field('text') id!: string;
  @Field('text') @MaxLength(50) @Index({ isUnique: true }) name!: string;

  get label(): string {
    return `@${this.name}`;
  }
}

@MongooseModel('orm_mongoose_notes', { schema: { timestamps: true } })
@Index({ fields: { status: 1, score: -1 } })
class Note {
  @Field('text') @MaxLength(20) title!: string;
  @Field('integer') @Min(0) @Max(10) score!: number;
  @Field("'draft' | 'sent'") status!: 'draft' | 'sent';
  @Field('text | null') @Prop({ default: null }) body!: string | null;
  @Field('List<text>') tags!: string[];
  @Field(Address) address!: Address;
  @Field('text') @Ref(() => Author) author!: string;

  static byStatus(this: mongoose.Model<Note>, status: Note['status']) {
    return this.find({ status });
  }
}

@MongooseModel('orm_mongoose_memos')
class Memo {
  @Field('text') id!: string;
  @Field('text') @InPair() @Search('high') title!: string;
  @Field("'low' | 'high'") @Search('middle') level!: 'low' | 'high';
}

class Plain {
  @Field('text') name!: string;
}

const OPTIONS: DocumentMongodbOptions = { url: 'mongodb://localhost:1', database: 'x' };

afterEach(() => {
  mongooses.$testReset();
  documents.$testReset();
  searches.$testReset();
  ormMongooseMetrics.$testReset();
});

describe('[2.1] schema', () => {
  it('[2.1.1] builds the paths of the fields with the limits of their validators', () => {
    const schema = mongooseSchemas.of(Note);
    expect(schema.path('title').options).toMatchObject({ required: true, maxlength: 20 });
    expect(schema.path('score').options).toMatchObject({ type: Number, min: 0, max: 10 });
    expect(schema.path('status').options).toMatchObject({ enum: ['draft', 'sent'] });
    expect(schema.path('body').options).toMatchObject({ default: null });
    expect(schema.path('body').options['required']).toBeUndefined();
    expect(schema.path('tags').instance).toBe('Array');
    expect(schema.path('address.city').instance).toBe('String');
    expect(schema.path('author').options).toMatchObject({ ref: 'Author' });
    expect(schema.get('collection')).toBe('orm_mongoose_notes');
    expect(schema.get('timestamps')).toBe(true);
  });

  it('[2.1.2] adds the indexes, leaves out id and loads the class', () => {
    expect(mongooseSchemas.of(Note).indexes()).toContainEqual([{ status: 1, score: -1 }, {}]);
    const author = mongooseSchemas.of(Author);
    expect(author.indexes()).toEqual([[{ name: 1 }, { unique: true }]]);
    expect(author.path('id')).toBeUndefined();
    expect(Object.keys(author.virtuals)).toContain('label');
    expect(Object.keys(mongooseSchemas.of(Note).statics)).toContain('byStatus');
  });

  it('[2.1.3] a class without @MongooseModel is refused', () => {
    expect(testTool.codeOf(() => mongooseSchemas.of(Plain))).toBe('leyyo.orm.mongoose.not-a-model');
  });

  it('[2.1.4] reads the indexes of embedded classes under their path', () => {
    expect(mongooseSchemas.of(Note).indexes()).toContainEqual([{ 'address.city': 1 }, {}]);
  });
});

describe('[2.2] setup', () => {
  it('[2.2.1] attaches an instance with its models, main by default', () => {
    const main = OrmMongoose.create().configure(OPTIONS).models(Note, Author).attach();
    expect(main.name).toBe('main');
    expect(mongooses.get()).toBe(main);
    expect(testTool.codeOf(() => main.store)).toBe('leyyo.orm.not-resolved');
  });

  it('[2.2.2] needs .configure(...) and models, each once', () => {
    expect(
      (testTool.errorOf(() => OrmMongoose.create().models(Note).attach()) as DeveloperError).params,
    ).toMatchObject({
      method: 'configure',
    });
    mongooses.$testReset();
    expect(testTool.codeOf(() => OrmMongoose.create('empty').models())).toBe(
      'leyyo.orm.mongoose.no-models',
    );
    const setup = OrmMongoose.create('twice').models(Note);
    expect(testTool.codeOf(() => setup.models(Author))).toBe('leyyo.orm.repeated-option');
  });

  it('[2.2.3] a model class is checked at attach', () => {
    expect(
      testTool.codeOf(() => OrmMongoose.create().configure(OPTIONS).models(Plain).attach()),
    ).toBe('leyyo.orm.mongoose.not-a-model');
  });

  it('[2.2.4] @InjectMongoose reads the pool on every access', () => {
    @Injectable()
    class Notes {
      @InjectMongoose('notes') accessor db!: OrmMongoose;
    }
    const notes = new Notes();
    expect(testTool.codeOf(() => notes.db)).toBe('leyyo.orm.not-found');
    const item = OrmMongoose.create('notes').configure(OPTIONS).models(Note).attach();
    expect(notes.db).toBe(item);
  });
});

// Runs against a real server when DOCUMENT_MONGODB_URL is set, with the other DOCUMENT_MONGODB_*
// keys of its config; skipped otherwise.
const isSet = testTool.envOf('DOCUMENT_MONGODB')['url'] !== undefined;

describe.skipIf(!isSet)('[2.3] MongoDB server', () => {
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

  it('[2.3.1] opens a store of its own and closes it', async () => {
    const item = OrmMongoose.create().configure(options).models(Note, Author).attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    expect(item.isOwned).toBe(true);
    const [title, author] = await roundTrip(item, 'own');
    expect(title).toBe('own');
    expect(author).toMatch(/^a-own-/);
    const store = item.store;
    await host.close();
    expect(store.isConnected).toBe(false);
  });

  it('[2.3.2] shares an attached store with the same parameters and leaves it open', async () => {
    const store = DocumentMongodb.create().configure(options).attach();
    await store.connect();
    try {
      const item = OrmMongoose.create().configure(options).models(Note, Author).attach();
      const host = new OrmMongooseHost();
      await host.resolve();
      expect(item.isOwned).toBe(false);
      expect(item.store).toBe(store);
      expect((await roundTrip(item, 'shared'))[0]).toBe('shared');
      await host.close();
      await expect(store.ping()).resolves.toBeUndefined();
    } finally {
      await store.close();
    }
  });

  it('[2.3.3] validates with the limits of the fields and runs the schema hook', async () => {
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
      await expect(
        notes.create({ title: 'x'.repeat(21), score: 11, status: 'draft', author: 'nope' }),
      ).rejects.toBeInstanceOf(mongoose.Error.ValidationError);
      expect(saved).toEqual(['x'.repeat(21)]);
      expect(testTool.codeOf(() => item.model('Missing'))).toBe('leyyo.orm.mongoose.unknown-model');
    } finally {
      await host.close();
    }
  });

  it('[2.3.4] keeps the search index of a model current and answers pairs from it', async () => {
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
      const found = await item.pairs(Memo, { query: 'apples' });
      expect(found.items).toEqual([{ id: first.id, name: 'Buy apples' }]);
      expect(found.pagination).toEqual({ limit: 20, offset: 0, total: 1 });
      const high = await item.search(Memo, {
        where: [{ name: 'level', op: 'eq', values: ['high'] }],
      });
      expect(high.items.map((d) => d.title)).toEqual(['Fix the car']);
      await memos.findOneAndUpdate({ _id: second._id }, { title: 'Fix the bike' }, { new: true });
      expect((await item.pairs(Memo, { query: 'bike' })).items.map((p) => p.id)).toEqual([
        second.id,
      ]);
      await second.deleteOne();
      expect((await item.pairs(Memo, { query: 'bike' })).items).toEqual([]);
      expect((await item.pairs(Memo)).items.map((p) => p.name)).toEqual(['Buy apples']);
      expect(await item.pairsOf(Memo, [first.id])).toEqual([{ id: first.id, name: 'Buy apples' }]);
      expect(await item.reindex(Memo)).toBe(1);
      await memos.deleteMany({});
    } finally {
      await host.close();
    }
  });

  it('[2.3.5] measures the operations of the models, failed ones too', async () => {
    const { factory, counted } = metricsRecorder();
    ormMongooseMetrics.attach(factory);
    const item = OrmMongoose.create().configure(options).models(Memo).attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    try {
      const memos = item.model(Memo);
      const memo = await memos.create({ title: 'Measured', level: 'low' });
      await memos.findById(memo._id);
      await expect(memos.create({ title: 'Bad', level: 'nope' as 'low' })).rejects.toBeDefined();
      await memos.deleteMany({});
    } finally {
      await host.close();
    }
    const prefix = 'mongoose_operations_total connection=main,model=Memo';
    expect(counted).toEqual(
      expect.arrayContaining([
        `${prefix},operation=save,result=ok`,
        `${prefix},operation=findOne,result=ok`,
        `${prefix},operation=deleteMany,result=ok`,
      ]),
    );
  });

  it('[2.3.6] pairsOf leaves out ids that are no ObjectId, instead of failing the query', async () => {
    const item = OrmMongoose.create().configure(options).models(Memo).attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    try {
      const memos = item.model(Memo);
      await memos.deleteMany({});
      const first = await memos.create({ title: 'Buy apples', level: 'low' });
      expect(await item.pairsOf(Memo, ['abc', first.id, ''])).toEqual([
        { id: first.id, name: 'Buy apples' },
      ]);
      await memos.deleteMany({});
    } finally {
      await host.close();
    }
  });

  it('[2.3.7] a taken unique key is DocumentExistsError, not the error 11000 of MongoDB', async () => {
    const item = OrmMongoose.create().configure(options).models(Author).attach();
    const host = new OrmMongooseHost();
    await host.resolve();
    try {
      const authors = item.model(Author);
      await authors.init();
      const name = `dup-${String(Date.now())}`;
      await authors.create({ name });
      await expect(authors.create({ name })).rejects.toBeInstanceOf(DocumentExistsError);
      await authors.deleteMany({ name });
    } finally {
      await host.close();
    }
  });

  it('[2.3.8] a failure of the search engine never fails the write', async () => {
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
      expect(await memos.countDocuments({ _id: memo._id })).toBe(1);
    } finally {
      vi.restoreAllMocks();
      await memos.deleteMany({});
      await host.close();
    }
  });
});
