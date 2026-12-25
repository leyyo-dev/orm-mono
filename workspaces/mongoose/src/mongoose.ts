import { DeveloperError, type AnyClass } from '@leyyo/core';
import {
  DocumentExistsError,
  documents,
  DocumentTimeoutError,
  DocumentUnavailableError,
  type DocumentBase,
} from '@leyyo/document';
import type { DocumentMongodb, DocumentMongodbOptions } from '@leyyo/document-mongodb';
import type { DisplayLookup } from '@leyyo/entity-types';
import {
  createOrmOpening,
  createOrmPool,
  OrmListing,
  ormSearchEngines,
  OrmSetup,
  ormShare,
  type OrmPage,
  type OrmLookupRequest,
  type OrmPool,
  type OrmSearchRef,
  ormErrorMapper,
  type OrmErrorClasses,
} from '@leyyo/orm';
import type { SearchRequest } from '@leyyo/search';
import mongoose, { type Connection, type Model, type Schema } from 'mongoose';
import { ormMongooseMetrics } from './metrics.ts';
import { mongooseSchemas } from './schema.ts';

/** A model written by hand: its name and its schema, for models without a DTO class. */
export interface OrmMongooseSchemaModel {
  readonly name: string;
  readonly schema: Schema;
}

/** A model of `.models(...)`: a class with `@MongooseModel`, or a schema written by hand. */
export type OrmMongooseModelSource = AnyClass | OrmMongooseSchemaModel;

/**
 * What `.schema(...)` takes: called with the schema of every model before it is compiled, for
 * Mongoose's own hooks, plugins and virtuals (`schema.pre('save', ...)`, `schema.plugin(...)`).
 */
export type OrmMongooseSchemaHook = (schema: Schema, model: OrmMongooseModelSource) => void;

/** The FQN of the config of `@leyyo/document-mongodb`, read when `.configure()` has no options. */
const MONGODB_CONFIG = 'leyyo.document.mongodb.DocumentMongodbConfig';

/** What `@leyyo/document-mongodb` gives the adapter: its class, loaded at bootstrap. */
interface OrmMongooseDriver {
  create(name: string): {
    configure(value: object | string): { readonly $leyyo: { build(): DocumentBase } };
  };
}

/** The error classes of `@leyyo/document` the errors of MongoDB map to. */
const MONGO_ERRORS: OrmErrorClasses = {
  duplicate: DocumentExistsError,
  unavailable: DocumentUnavailableError,
  // A timeout fails the call only (504); the store stays up.
  timeout: DocumentTimeoutError,
};

/** The operations measured: query, document and aggregate middleware of Mongoose. */
const MEASURED = [
  'find',
  'findOne',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'countDocuments',
  'estimatedDocumentCount',
  'distinct',
  'save',
  'aggregate',
];

/** The Mongoose instances of the process: `mongooses.get('reports')`. */
export const mongooses: OrmPool<OrmMongoose> = createOrmPool<OrmMongoose>('mongoose');

/** What the setup gives the instance. */
interface OrmMongooseGiven {
  readonly options: DocumentMongodbOptions | undefined;
  readonly models: readonly OrmMongooseModelSource[];
  readonly hook: OrmMongooseSchemaHook | undefined;
  readonly search: OrmSearchRef | undefined;
}

/** A hydrated document as the listing reads it: `id` is Mongoose's text of `_id`. */
type MongooseRow = Record<string, unknown> & { readonly id: string };

/**
 * The setup of a Mongoose instance: `.configure(options?)` and `.models(...)` (required),
 * `.schema(...)` (optional), `.attach()`. Each method is called at most once; a setup is attached
 * once, and one left without `.attach()` is attached at the start.
 */
export class OrmMongooseSetup extends OrmSetup<OrmMongoose> {
  private _options: DocumentMongodbOptions | null | undefined;
  private _models: readonly OrmMongooseModelSource[] | undefined;
  private _hook: OrmMongooseSchemaHook | undefined;
  private _search: OrmSearchRef | undefined;

  /** Takes the name given to `create`. */
  constructor(name: string | undefined) {
    super(mongooses, name);
  }

  /**
   * The options of the MongoDB store (`url`, `database`, ...). Without them the config of
   * `@leyyo/document-mongodb` is read at bootstrap (`DOCUMENT_MONGODB_*`, an instance named
   * `reports` `DOCUMENT_MONGODB_REPORTS_*`).
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  configure(options?: DocumentMongodbOptions): this {
    this.assertOpen();
    this.assertOnce(this._options, 'configure');
    this._options = options ?? null;
    return this;
  }

  /**
   * The models of the instance: classes with `@MongooseModel`, or `{ name, schema }` written by
   * hand.
   * @throws {DeveloperError} `leyyo.orm.mongoose.no-models` for an empty list,
   * `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  models(...models: OrmMongooseModelSource[]): this {
    this.assertOpen();
    this.assertOnce(this._models, 'models');
    if (models.length === 0) {
      throw new DeveloperError(
        'leyyo.orm.mongoose.no-models',
        `.models(...) of the Mongoose setup "${this.name}" needs a model`,
        {
          name: this.name,
          hint: 'The instance compiles the models it is given on its connection; an empty list gives it nothing to work with.',
          fix: "Pass the model classes (with @MongooseModel) or { name, schema } objects: .models(Note, { name: 'Tag', schema: tagSchema }).",
        },
      );
    }
    this._models = models;
    return this;
  }

  /**
   * A function called with the schema of every model before it is compiled, for Mongoose's own
   * hooks, plugins and virtuals.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  schema(hook: OrmMongooseSchemaHook): this {
    this.assertOpen();
    this.assertOnce(this._hook, 'schema');
    this._hook = hook;
    return this;
  }

  /**
   * The engine of `@leyyo/search` the models with `@Search` fields are indexed in: its name in
   * `searches` or the engine. Saved and deleted documents are written into it by hooks of the
   * schemas; `lookups` and `search` read it.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  search(engine: OrmSearchRef = 'main'): this {
    this.assertOpen();
    this.assertOnce(this._search, 'search');
    this._search = engine;
    return this;
  }

  /**
   * Creates the instance and adds it to the pool; its store is opened or shared at bootstrap. The
   * schemas of the classes are built here, so a wrong class fails at once.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`, `leyyo.orm.missing-options`, `leyyo.orm.attached`,
   * `leyyo.orm.invalid-name`, `leyyo.orm.duplicate-name`, and the errors of the schema builder.
   */
  attach(): OrmMongoose {
    this.assertOpen();
    const options = this.assertGiven(this._options, 'configure');
    const models = this.assertGiven(this._models, 'models');
    for (const model of models) {
      if (typeof model === 'function') {
        mongooseSchemas.of(model);
      }
    }
    const given: OrmMongooseGiven = {
      options: options ?? undefined,
      models,
      hook: this._hook,
      search: this._search,
    };
    return this.finish(() => new OrmMongoose(this.name, given));
  }
}

/**
 * Mongoose on a MongoDB store of `@leyyo/document-mongodb`:
 * `OrmMongoose.create().configure().models(User, Order).attach()`. At bootstrap it opens a store
 * of its own, or shares an attached store with the same parameters; the Mongoose connection runs
 * on the store's client (`setClient`), and its models are compiled on first use.
 */
export class OrmMongoose {
  /** The name of the instance, unique among the Mongoose instances of the process. */
  readonly name: string;
  private readonly _given: OrmMongooseGiven;
  private _store: DocumentMongodb | undefined;
  private _isOwned = false;
  private _connection: Connection | undefined;
  private readonly _listings = new Map<AnyClass, OrmListing<MongooseRow>>();
  private readonly _opening = createOrmOpening();

  /** The setup of a Mongoose instance. */
  static create(name?: string): OrmMongooseSetup {
    return new OrmMongooseSetup(name);
  }

  /** Created by `OrmMongooseSetup.attach()`; never call it yourself. */
  constructor(name: string, given: OrmMongooseGiven) {
    this.name = name;
    this._given = given;
  }

  /**
   * The MongoDB store of the instance: its own, or the attached one it shares.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap.
   */
  get store(): DocumentMongodb {
    if (this._store === undefined) {
      throw new DeveloperError(
        'leyyo.orm.not-resolved',
        `The store of the Mongoose instance "${this.name}" is known once the application starts`,
        {
          kind: 'mongoose',
          name: this.name,
          hint: 'OrmMongooseHost opens or shares the store at bootstrap; before it, store and native have nothing to give.',
          fix: 'Read store, native or model(...) in a method that runs after bootstrap (a request handler, a lifecycle hook), not in a constructor or at import.',
        },
      );
    }
    return this._store;
  }

  /** Whether the instance opened its store itself, instead of sharing an attached one. */
  get isOwned(): boolean {
    return this._isOwned;
  }

  /**
   * The Mongoose connection on the store's client, with the models compiled, created on first
   * use.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap,
   * `leyyo.document.not-open` while the store is closed.
   */
  get native(): Connection {
    if (this._connection === undefined) {
      const { client, db } = this.store.connected;
      const connection = mongoose
        .createConnection()
        .setClient(client)
        .useDb(db.databaseName, { useCache: true });
      for (const model of this._given.models) {
        const name = typeof model === 'function' ? mongooseSchemas.nameOf(model) : model.name;
        const schema =
          typeof model === 'function' ? mongooseSchemas.of(model).clone() : model.schema;
        this._measure(schema, name);
        if (typeof model === 'function') {
          this._indexHooks(schema, this.listing(model));
        }
        this._given.hook?.(schema, model);
        connection.model(name, schema);
      }
      this._connection = connection;
    }
    return this._connection;
  }

  /**
   * The model of a class given to `.models(...)`, or of a name.
   * @throws {DeveloperError} `leyyo.orm.mongoose.unknown-model`, and the errors of `native`.
   */
  model<T>(model: (abstract new (...args: never[]) => T) | string): Model<T> {
    const name = typeof model === 'string' ? model : mongooseSchemas.nameOf(model);
    const connection = this.native;
    if (!connection.modelNames().includes(name)) {
      throw new DeveloperError(
        'leyyo.orm.mongoose.unknown-model',
        `${name} is not a model of the Mongoose instance "${this.name}"`,
        {
          name: this.name,
          model: name,
          known: connection.modelNames(),
          hint: 'The connection of an instance holds only the models given to its .models(...), under their model names.',
          fix: `Add the model to .models(...) of the "${this.name}" setup, or ask for one of: ${connection.modelNames().join(', ')}.`,
        },
      );
    }
    return connection.model<T>(name);
  }

  /**
   * Loads `@leyyo/document-mongodb` and makes the store: an attached store with the same
   * parameters is shared, otherwise the instance opens one of its own. `OrmMongooseHost` calls it
   * at bootstrap, after the config is loaded.
   * @throws {DeveloperError} `leyyo.orm.mongoose.missing-driver`, `leyyo.orm.ambiguous-share`, the
   * errors of the store's config and of its connect.
   */
  async resolve(signal?: AbortSignal): Promise<void> {
    if (this._store !== undefined) {
      return;
    }
    await this._opening.run(() => this._open(signal));
  }

  /** Opens or shares the store; on a failure after it opened one, it is closed again. */
  private async _open(signal: AbortSignal | undefined): Promise<void> {
    if (this._store !== undefined) {
      return;
    }
    // Set again by this opening: the value of a closed instance stays readable until then.
    this._isOwned = false;
    const context = { kind: 'mongoose', name: this.name };
    let driver: OrmMongooseDriver;
    try {
      driver = (await import('@leyyo/document-mongodb')).DocumentMongodb;
    } catch (e) {
      throw new DeveloperError(
        'leyyo.orm.mongoose.missing-driver',
        `The Mongoose instance "${this.name}" needs @leyyo/document-mongodb; install it`,
        {
          name: this.name,
          reason: e instanceof Error ? e.message : String(e),
          hint: 'The instance opens or shares its MongoDB client through @leyyo/document-mongodb, an optional peer installed by the application.',
          fix: 'npm install @leyyo/document @leyyo/document-mongodb',
        },
      );
    }
    const own = driver
      .create(this.name)
      .configure(this._given.options ?? MONGODB_CONFIG)
      .$leyyo.build() as DocumentMongodb;
    const shared = ormShare.find<DocumentBase>(own, documents.list(), context);
    if (shared === undefined) {
      await this._opening.within(signal, context, {
        run: () => own.connect(signal),
        drop: () => own.close(),
      });
      this._isOwned = true;
    } else {
      // A shared store opens on its first use (dsr.3.8), so it may not be open yet; opening it
      // again is nothing, and its own host closes it. Through `connections`, as the SQL adapters: an
      // optional one that is down does not fail the instance.
      await this._opening.within(signal, context, {
        run: () => ormShare.open(shared, 'document', context),
      });
    }
    this._store = (shared as DocumentMongodb | undefined) ?? own;
    try {
      await this._opening.within(signal, context, { run: () => this._attachSearch() });
    } catch (e) {
      await this._opening.cleaned(signal, context, () => this._forget());
      throw e;
    }
  }

  /**
   * The listing of a model class given to `.models(...)`: its lookups and its search index.
   * @throws {DeveloperError} `leyyo.orm.mongoose.unknown-model`, and the errors of `OrmListing`.
   */
  listing(cls: AnyClass): OrmListing<MongooseRow> {
    let listing = this._listings.get(cls);
    if (listing === undefined) {
      if (!this._given.models.includes(cls)) {
        throw new DeveloperError(
          'leyyo.orm.mongoose.unknown-model',
          `${cls.name} is not a model of the Mongoose instance "${this.name}"`,
          {
            name: this.name,
            model: cls.name,
            hint: 'An instance lists and searches only the model classes given to its .models(...).',
            fix: `Add ${cls.name} to .models(...) of the "${this.name}" setup, or use the instance that has it: mongooses.get('other-name').`,
          },
        );
      }
      const model = (): Model<MongooseRow> => this.model<MongooseRow>(mongooseSchemas.nameOf(cls));
      // The lookups are read by `_id`, an ObjectId: another text never reaches the query.
      listing = new OrmListing<MongooseRow>(
        cls,
        {
          byIds: async (ids) => model().find({ _id: { $in: ids } }),
          page: async (offset, limit) => {
            const [rows, total] = await Promise.all([
              model().find().sort({ _id: 1 }).skip(offset).limit(limit),
              model().countDocuments(),
            ]);
            return { rows, total };
          },
        },
        'id',
        'object-id',
      );
      this._listings.set(cls, listing);
    }
    return listing;
  }

  /** A page of lookups of a model (`g:pag.5.1`); a query searches its index. */
  lookups(cls: AnyClass, request?: OrmLookupRequest): Promise<OrmPage<DisplayLookup>> {
    return this.listing(cls).lookups(request);
  }

  /** The lookups of the ids of a model, in their order. */
  lookupsOf(cls: AnyClass, ids: readonly string[]): Promise<DisplayLookup[]> {
    return this.listing(cls).lookupsOf(ids);
  }

  /** The documents of a model that match a search of its index. */
  search<T>(
    cls: abstract new (...args: never[]) => T,
    request: SearchRequest,
  ): Promise<OrmPage<mongoose.HydratedDocument<T>>> {
    return this.listing(cls).search(request) as unknown as Promise<
      OrmPage<mongoose.HydratedDocument<T>>
    >;
  }

  /** Writes every document of a model into its index again; returns how many. */
  reindex(cls: AnyClass): Promise<number> {
    return this.listing(cls).reindex();
  }

  /** Uses the engine of `.search(...)` for the models with a search index. */
  private async _attachSearch(): Promise<void> {
    const ref = this._given.search;
    if (ref === undefined) {
      return;
    }
    const engine = await ormSearchEngines.resolve(ref);
    for (const model of this._given.models) {
      if (typeof model === 'function') {
        await this.listing(model).attachSearch(engine);
      }
    }
  }

  /**
   * The error of leyyo for an error of Mongoose or MongoDB (`ormErrorMapper.map`): a taken unique
   * key (11000) is `DocumentExistsError` (409), a lost or unreachable server
   * `DocumentUnavailableError`; any other error is returned as it is. The operations of the models
   * that are measured map their errors with it already; others (`insertMany`, `bulkWrite`, the
   * native driver) are mapped by the application: `throw mongoose.mapError(e)`. `op` names the
   * call in the message (`execute` by default).
   */
  mapError(e: unknown, op = 'execute'): unknown {
    return ormErrorMapper.map(e, MONGO_ERRORS, undefined, {
      connection: this.name,
      driver: 'mongoose',
      op,
    });
  }

  /**
   * Hands every operation of a model to `ormMongooseMetrics`: middleware before and after each
   * query, document and aggregate operation, and after a failed one.
   */
  private _measure(schema: Schema, model: string): void {
    const connection = this.name;
    const mapError = (e: unknown, op: string): unknown => this.mapError(e, op);
    const starts = new WeakMap<object, number>();
    for (const operation of MEASURED) {
      const done = (target: object, result: 'ok' | 'error'): void => {
        const startedAt = starts.get(target);
        starts.delete(target);
        ormMongooseMetrics.executed(
          connection,
          model,
          operation,
          result,
          startedAt === undefined ? 0 : (performance.now() - startedAt) / 1000,
        );
      };
      const on = schema as unknown as {
        pre(op: string, fn: (this: object) => void): void;
        post(
          op: string,
          fn:
            | ((this: object) => void)
            | ((this: object, e: unknown, res: unknown, next: (e?: unknown) => void) => void),
        ): void;
      };
      on.pre(operation, function (this: object) {
        starts.set(this, performance.now());
      });
      on.post(operation, function (this: object) {
        done(this, 'ok');
      });
      on.post(
        operation,
        function (this: object, e: unknown, _res: unknown, next: (e?: unknown) => void) {
          done(this, 'error');
          // A taken unique key is a 409 of leyyo, not the error 11000 answered as a 500.
          next(mapError(e, operation));
        },
      );
    }
  }

  /**
   * Keeps the index of a model current: saved and updated documents are written, deleted ones
   * removed. Writes of many documents (`updateMany`, `deleteMany`) are not seen; `reindex` covers
   * them.
   */
  private _indexHooks(schema: Schema, listing: OrmListing<MongooseRow>): void {
    if (listing.index === undefined) {
      return;
    }
    // A failure of the engine is logged, never thrown to the writer (the document is written).
    // The hooks run after each operation, also inside a transaction of a session, before its
    // commit: a document of an aborted transaction may reach the index, where reads leave it out.
    const written = async (doc: unknown): Promise<void> => {
      if (doc !== null && typeof doc === 'object') {
        await listing.keepIndexed((l) => l.indexRows([doc as MongooseRow]));
      }
    };
    const removed = async (doc: unknown): Promise<void> => {
      if (doc !== null && typeof doc === 'object') {
        await listing.keepIndexed((l) => l.removeIds([(doc as MongooseRow).id]));
      }
    };
    schema.post('save', written);
    schema.post('findOneAndUpdate', written);
    schema.post('findOneAndReplace', written);
    schema.post('findOneAndDelete', removed);
    schema.post('deleteOne', { document: true, query: false }, removed);
  }

  /**
   * Closes the store the instance owns, and with it the client of the connection; a shared store
   * is closed by its own lifecycle, so the connection is only dropped.
   */
  async close(): Promise<void> {
    await this._opening.settled();
    await this._forget();
  }

  /** Closes the store the instance owns and forgets it, so a next `resolve` opens it again. */
  private async _forget(): Promise<void> {
    const store = this._isOwned ? this._store : undefined;
    this._connection = undefined;
    this._store = undefined;
    await store?.close();
  }
}
