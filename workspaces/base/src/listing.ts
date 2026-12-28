import {
  connections,
  DeveloperError,
  GatewayTimeoutError,
  logger,
  ServiceUnavailableError,
  type AnyClass,
} from '@leyyo/core';
import {
  LookupKeyItems,
  type DisplayLookup,
  type LookupKey,
  type SearchLevel,
} from '@leyyo/entity-types';
import type {
  SearchBase,
  SearchDocument,
  SearchFieldSpec,
  SearchFieldType,
  SearchIndexSpec,
  SearchRequest,
  SearchValue,
} from '@leyyo/search';
import { ormMeta } from './decorators.ts';
import { ormModel, type OrmFieldModel, type OrmValueModel } from './model.ts';
import type { OrmIdType } from './orm-id-type.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('OrmListing'));

/** A field of a model description: its level, and its type in the index (`text` by default). */
export type OrmListingSearchField =
  | SearchLevel
  | {
      readonly level: SearchLevel;
      readonly type?: SearchFieldType;
      /** The field holds an array; only `text`, `keyword` and `number` fields may. */
      readonly isArray?: boolean;
    };

/**
 * A model described without a DTO class, for adapters whose models are not classes (Prisma): its
 * lookup, its search fields and its index.
 */
export interface OrmListingModel {
  /** The name of the model, for errors and the default index name. */
  readonly name: string;
  /** The field of each lookup key: `{ name: 'title', icon: 'kind' }`. */
  readonly lookup?: Readonly<Partial<Record<LookupKey, string>>>;
  /** The search fields by name: `{ title: 'high', status: { level: 'middle', type: 'keyword' } }`. */
  readonly search?: Readonly<Record<string, OrmListingSearchField>>;
  /** The texts a list search also sees, at no level (`low`). */
  readonly low?: readonly string[];
  /** The search index, snake_case; the name in snake_case when missing. */
  readonly index?: string;
}

/** The FQNs of the pipes of `@Pii` and `@Secret` of `@leyyo/core`. */
const PII_FQN = 'leyyo.core.Pii';
const SECRET_FQN = 'leyyo.core.Secret';

/** Whether a text is an id of a type, in the form the database gives it back. */
const ID_CHECKS: Readonly<Record<OrmIdType, (id: string) => boolean>> = {
  string: () => true,
  number: (id) => /^-?(0|[1-9]\d*)$/.test(id) && Number.isSafeInteger(Number(id)),
  bigint: (id) => /^-?(0|[1-9]\d*)$/.test(id),
  uuid: (id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  'object-id': (id) => /^[0-9a-f]{24}$/i.test(id),
};

/** What an adapter reads for the listing of a model. */
export interface OrmRows<R> {
  /** The rows of the ids; missing ones are left out, the order does not matter. */
  byIds(ids: readonly string[]): Promise<R[]>;
  /** A page of the rows in the order of their ids, and the number of all rows. */
  page(offset: number, limit: number): Promise<{ readonly rows: R[]; readonly total: number }>;
}

/** What a page of lookups asks: the search text and the page (`g:pag.5.1`). */
export interface OrmLookupRequest {
  /** The search text; needs the model's search index. */
  readonly query?: string | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

/** A page of a list in the shape of the list endpoints (`g:pag.3.1`). */
export interface OrmPage<T> {
  readonly items: T[];
  readonly pagination: { readonly limit: number; readonly offset: number; readonly total: number };
}

/** The limits of a page; values outside them are corrected, never refused (`g:pag.2.7`). */
const LIMIT = { min: 1, max: 100, fallback: 20 } as const;
/** The types of search fields that may hold arrays. */
const ARRAY_TYPES: readonly SearchFieldType[] = ['text', 'keyword', 'number'];
/** The suffix of the index the lookup search uses. */
const SUGGEST = '_suggest';
/** The field of the texts without `@Search`. */
const LOW = 'low';
/** Search engines answer at most this far into a result. */
const MAX_WINDOW = 1000;

/** A class name in snake_case, as search indexes are named: `OrderLine` → `order_line`. */
const snakeOf = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();

/**
 * The listing of one model of an adapter: its lookups (`@InLookup`) and its search index
 * (`@Search`, `@SearchIndex`) in a `@leyyo/search` engine. The adapter creates one per model
 * class with the rows it reads, keeps the index current from its write hooks (`index`, `remove`)
 * and answers `lookups` and `search` with it.
 */
export class OrmListing<R extends object> {
  /** The name of the model: the class name, or the description's. */
  readonly name: string;
  /**
   * The name of the search index; `undefined` when no field has `@Search`. The lookup search uses a
   * second index, `{index}_suggest`, with the `high` and `middle` texts only.
   */
  readonly index: string | undefined;
  private readonly _rows: OrmRows<R>;
  private readonly _idField: string;
  private readonly _isId: (id: string) => boolean;
  private readonly _lookupFields: Partial<Record<LookupKey, string>>;
  private readonly _searchFields: ReadonlyMap<string, SearchFieldSpec>;
  /** The `@Search` fields of type `text`: the lookup search looks at them. */
  private readonly _suggestFields: readonly string[];
  /** The texts of the model without `@Search`: a list search sees them as `low`. */
  private readonly _lowFields: readonly string[];
  private _engine: SearchBase | undefined;
  /** Whether the indexes are still to be made: the engine was down when the search was attached. */
  private _isIndexPending = false;
  /** The making of the indexes under way, shared by the calls meanwhile. */
  private _indexing: Promise<void> | undefined;
  /** Removes the listener of the engine's return, once the indexes are made. */
  private _offRestore: (() => void) | undefined;

  /**
   * The id type of a field of a class by its `@Field`: `number` for an integer or a number,
   * `bigint` for a bigint, `string` otherwise (an adapter gives `uuid` or `object-id` itself).
   */
  static idTypeOf(cls: AnyClass, field: string): OrmIdType {
    const kind = ormModel.fields(cls).find((f) => f.name === field)?.kind;
    return kind === 'integer' || kind === 'number'
      ? 'number'
      : kind === 'bigint'
        ? 'bigint'
        : 'string';
  }

  /**
   * An id as the database's key takes it: a number for `number`, a bigint for `bigint`, the text
   * otherwise. The id is one `lookupsOf` let through (its form matches the type).
   */
  static idValueOf(id: string, idType: OrmIdType | undefined): unknown {
    return idType === 'number' ? Number(id) : idType === 'bigint' ? BigInt(id) : id;
  }

  /**
   * Reads the decorators of a model class, or takes a model description; `idField` is the field of
   * the row that holds its id (`id` by default); `idType` what its ids look like (for a class, the
   * type of `idField` by `idTypeOf`; `string` for a description).
   * @throws {DeveloperError} `leyyo.orm.no-fields`, `leyyo.orm.search-type` for a search field
   * whose type no search field can hold.
   */
  constructor(
    model: AnyClass | OrmListingModel,
    rows: OrmRows<R>,
    idField = 'id',
    idType?: OrmIdType,
  ) {
    this._rows = rows;
    this._idField = idField;
    this._isId =
      ID_CHECKS[
        idType ?? (typeof model === 'function' ? OrmListing.idTypeOf(model, idField) : 'string')
      ];
    const specs = new Map<string, SearchFieldSpec>();
    if (typeof model === 'function') {
      this.name = model.name;
      const fields = ormModel.fields(model);
      const names = fields.map((f) => f.name);
      this._lookupFields = ormMeta.lookupFields(model, names);
      const searched = ormMeta.searchFields(model, names);
      const low: string[] = [];
      for (const field of fields) {
        const marked = searched.get(field.name);
        const privacy = this._privacyOf(field);
        if (privacy === 'secret' || (privacy === 'pii' && marked === undefined)) {
          // The index is an exit like a log line: a `@Secret` field never reaches it, a `@Pii`
          // one only as a `@Search` field, a choice the model made on purpose.
          continue;
        }
        if (marked !== undefined) {
          specs.set(field.name, this._searchSpec(field, marked.type));
        } else if (
          field.name !== idField &&
          (field.kind === 'string' || (field.kind === 'array' && field.item?.kind === 'string'))
        ) {
          low.push(field.name);
        }
      }
      this._lowFields = low;
      this.index =
        specs.size === 0 ? undefined : (ormMeta.searchIndex(model) ?? snakeOf(model.name));
    } else {
      this.name = model.name;
      this._lookupFields = { ...model.lookup };
      for (const [name, field] of Object.entries(model.search ?? {})) {
        const spec: { readonly type?: SearchFieldType; readonly isArray?: boolean } =
          typeof field === 'string' ? {} : field;
        const type = spec.type ?? 'text';
        if (spec.isArray === true && !ARRAY_TYPES.includes(type)) {
          throw new DeveloperError(
            'leyyo.orm.search-type',
            `${model.name}.${name}: only text, keyword and number search fields hold arrays`,
            {
              model: model.name,
              field: name,
              type,
              hint: 'The search engines index arrays of text, keyword and number values only; boolean and date fields hold one value.',
              fix: `Give ${name} the type 'text', 'keyword' or 'number' with isArray: true, or leave isArray out for a single ${type} value.`,
            },
          );
        }
        specs.set(name, spec.isArray === true ? { type, isArray: true } : { type });
      }
      this._lowFields = model.low ?? [];
      this.index = specs.size === 0 ? undefined : (model.index ?? snakeOf(model.name));
    }
    this._searchFields = specs;
    this._suggestFields = [...specs].filter(([, f]) => f.type === 'text').map(([n]) => n);
  }

  /** The engine the index lives in, once `attachSearch` was called. */
  get engine(): SearchBase | undefined {
    return this._engine;
  }

  /** The lookup of a row: `{ id, name, icon, color, bgColor, url }`; the name falls back to the id. */
  lookup(row: R): DisplayLookup {
    const values = row as Record<string, unknown>;
    const id = String(values[this._idField]);
    const lookup: DisplayLookup = { id, name: id };
    for (const key of LookupKeyItems) {
      const field = this._lookupFields[key];
      const value = field === undefined ? undefined : values[field];
      if (
        (typeof value === 'string' && value !== '') ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        lookup[key] = String(value);
      }
    }
    return lookup;
  }

  /**
   * The lookups of the ids, in their order; missing ones are left out, and so are ids the key cannot
   * hold (`abc` of a number key, a text that is no UUID or ObjectId): they never reach the
   * database.
   */
  async lookupsOf(ids: readonly string[]): Promise<DisplayLookup[]> {
    return (await this._inOrder(ids.filter((id) => this._isId(id)))).map((r) => this.lookup(r));
  }

  /**
   * A page of lookups: the matches of `query` in the search index, or every row in the order of
   * its id without one. `limit` and `offset` are corrected into their limits.
   * @throws {DeveloperError} `leyyo.orm.no-search` for a query on a model without a search index
   * or before `attachSearch`; the errors of the engine.
   */
  async lookups(request: OrmLookupRequest = {}): Promise<OrmPage<DisplayLookup>> {
    const query = request.query?.trim() ?? '';
    // The window of the engine limits a search only; the database pages every row.
    const { limit, offset } = this._pageOf(request, query !== '');
    if (query === '') {
      const page = await this._rows.page(offset, limit);
      return {
        items: page.rows.map((r) => this.lookup(r)),
        pagination: { limit, offset, total: page.total },
      };
    }
    const { engine, index } = this._searchOf();
    await this._indexed();
    const result = await engine.search(`${index}${SUGGEST}`, { query, limit, offset });
    const items = await this._inOrder(result.items.map((d) => d.id));
    return {
      items: items.map((r) => this.lookup(r)),
      pagination: { limit, offset, total: result.total },
    };
  }

  /**
   * The rows that match a search of the index, in the engine's order.
   * @throws {DeveloperError} `leyyo.orm.no-search`; the errors of the engine.
   */
  async search(request: SearchRequest): Promise<OrmPage<R>> {
    const { engine, index } = this._searchOf();
    await this._indexed();
    const { limit, offset } = this._pageOf(request, true);
    const result = await engine.search(index, { ...request, limit, offset });
    const items = await this._inOrder(result.items.map((d) => d.id));
    return { items, pagination: { limit, offset, total: result.total } };
  }

  /**
   * The spec of the search index: a field per `@Search`, and `low` with the other texts of the
   * model.
   */
  spec(): SearchIndexSpec {
    return {
      fields: {
        ...Object.fromEntries(this._searchFields),
        ...(this._lowFields.length === 0 ? {} : { [LOW]: { type: 'text', isArray: true } }),
      },
    };
  }

  /** The spec of the suggest index: the `@Search` fields of type `text`. */
  suggestSpec(): SearchIndexSpec {
    return {
      fields: Object.fromEntries(
        this._suggestFields.flatMap((n) => {
          const spec = this._searchFields.get(n);
          return spec === undefined ? [] : [[n, spec]];
        }),
      ),
    };
  }

  /**
   * The search document of a row: its id, its `@Search` fields (dates as ISO 8601) and `low`, the
   * other texts. A `@Secret` field is never in it, a `@Pii` one only as a `@Search` field.
   * @see ISO 8601
   */
  document(row: R): SearchDocument {
    const values = row as Record<string, unknown>;
    const document: Record<string, SearchValue> = { id: String(values[this._idField]) };
    for (const [name, spec] of this._searchFields) {
      const value = this._searchValue(values[name], spec);
      if (value !== undefined) {
        document[name] = value;
      }
    }
    const low = this._lowFields.flatMap((n) => {
      const value = values[n];
      return typeof value === 'string'
        ? [value]
        : Array.isArray(value)
          ? value.filter((v): v is string => typeof v === 'string')
          : [];
    });
    if (low.length > 0) {
      document[LOW] = low;
    }
    return document as SearchDocument;
  }

  /** The suggest document of a row: its id and its `@Search` texts. */
  suggestDocument(row: R): SearchDocument {
    const full = this.document(row) as Record<string, SearchValue>;
    return Object.fromEntries([
      ['id', full['id']],
      ...this._suggestFields.flatMap((n) => (full[n] === undefined ? [] : [[n, full[n]]])),
    ]) as SearchDocument;
  }

  /**
   * Uses an engine for the index and makes the index there; does nothing for a model without
   * one. The adapter calls it at bootstrap. An engine whose setup said `.optional()` and that is
   * down (or does not answer in time) never stops the start: the indexes are made when it comes
   * back (`Connection.onRestore` of `@leyyo/core`), or before the first search or index write
   * that finds it up, whichever comes first; until then those fail with the engine's error.
   * @throws {BaseError} the error of a required engine, which stops the start.
   */
  async attachSearch(engine: SearchBase): Promise<void> {
    if (this.index === undefined) {
      return;
    }
    this._offRestore?.();
    this._offRestore = undefined;
    this._isIndexPending = true;
    this._indexing = undefined;
    this._engine = engine;
    try {
      await this._indexed();
    } catch (e) {
      const connection = connections.find('search', engine.name);
      const isDown =
        e instanceof ServiceUnavailableError ||
        e instanceof GatewayTimeoutError ||
        connection?.isUp === false;
      if (
        connection === undefined ||
        connection.isRequired ||
        e instanceof DeveloperError ||
        !isDown
      ) {
        this._engine = undefined;
        throw e;
      }
      log.warn('The search engine of a model is down; its indexes are made once it is back', e, {
        model: this.name,
        index: this.index,
        engine: engine.name,
      });
      // Run on every return of the engine until the indexes are made; `connections.stop` of the
      // engine's area removes it at shutdown.
      this._offRestore = connection.onRestore(() => this._indexed());
    }
  }

  /**
   * Runs an index write that follows a write of the database (`indexRows`, `removeIds`): a
   * failure of the engine is logged, never thrown. The row is written already, so a writer that
   * saw an error would retry it and write it twice; the index catches up with `reindex`.
   */
  async keepIndexed(work: (listing: this) => Promise<void>): Promise<void> {
    try {
      await work(this);
    } catch (e) {
      log.error('The search index missed a write; reindex it', e, {
        index: this.index,
      });
    }
  }

  /** Writes rows into the index; the adapter calls it after they were written. */
  async indexRows(rows: readonly R[]): Promise<void> {
    if (this.index !== undefined && this._engine !== undefined && rows.length > 0) {
      await this._indexed();
      await Promise.all([
        this._engine.upsert(
          this.index,
          rows.map((r) => this.document(r)),
        ),
        this._engine.upsert(
          `${this.index}${SUGGEST}`,
          rows.map((r) => this.suggestDocument(r)),
        ),
      ]);
    }
  }

  /** Removes ids from the index; the adapter calls it after the rows were deleted. */
  async removeIds(ids: readonly string[]): Promise<void> {
    if (this.index !== undefined && this._engine !== undefined && ids.length > 0) {
      await this._indexed();
      await Promise.all([
        this._engine.delete(this.index, ids),
        this._engine.delete(`${this.index}${SUGGEST}`, ids),
      ]);
    }
  }

  /**
   * Writes every row into the index again, page by page, for writes the hooks do not see (bulk
   * updates, other writers); returns how many rows were written.
   * @throws {DeveloperError} `leyyo.orm.no-search`.
   */
  async reindex(pageSize = 500): Promise<number> {
    this._searchOf();
    let offset = 0;
    for (;;) {
      const page = await this._rows.page(offset, pageSize);
      await this.indexRows(page.rows);
      offset += page.rows.length;
      if (page.rows.length < pageSize) {
        return offset;
      }
    }
  }

  /**
   * Makes the indexes when they are still to be made (the engine was down at the start); the
   * calls meanwhile share one making. Once made, removes the listener of the engine's return.
   * @throws {BaseError} the error of the engine.
   */
  private _indexed(): Promise<void> {
    const engine = this._engine;
    const index = this.index;
    if (!this._isIndexPending || engine === undefined || index === undefined) {
      return Promise.resolve();
    }
    this._indexing ??= (async () => {
      try {
        await engine.ensureIndex(index, this.spec());
        await engine.ensureIndex(`${index}${SUGGEST}`, this.suggestSpec());
        if (this._engine === engine) {
          this._isIndexPending = false;
          this._offRestore?.();
          this._offRestore = undefined;
        }
      } finally {
        this._indexing = undefined;
      }
    })();
    return this._indexing;
  }

  private _searchOf(): { engine: SearchBase; index: string } {
    if (this.index === undefined || this._engine === undefined) {
      throw new DeveloperError(
        'leyyo.orm.no-search',
        `${this.name} has no search index; mark its fields with @Search and give the adapter .search(...)`,
        {
          model: this.name,
          hint: 'DisplayLookup queries, search and reindex run on an engine of @leyyo/search, and need search fields and an engine for the model.',
          fix: "Mark fields with @Search('high' | 'middle') (or give search: { ... } in .listings(...)), and add .search() or .search('engine-name') to the setup.",
        },
      );
    }
    return { engine: this._engine, index: this.index };
  }

  /**
   * The page of a request, corrected into its limits; a search (`isSearch`) also stays inside the
   * window of the engine (`MAX_WINDOW` rows), a page of the database does not.
   */
  private _pageOf(
    request: {
      readonly limit?: number | undefined;
      readonly offset?: number | undefined;
    },
    isSearch: boolean,
  ): {
    limit: number;
    offset: number;
  } {
    const asked = request.limit ?? LIMIT.fallback;
    const limit = Number.isFinite(asked)
      ? Math.min(LIMIT.max, Math.max(LIMIT.min, Math.trunc(asked)))
      : LIMIT.fallback;
    const from = request.offset ?? 0;
    const offset = Number.isFinite(from) ? Math.max(0, Math.trunc(from)) : 0;
    return { limit, offset: isSearch ? Math.min(offset, MAX_WINDOW - limit) : offset };
  }

  /** The rows of the ids, in their order. */
  private async _inOrder(ids: readonly string[]): Promise<R[]> {
    if (ids.length === 0) {
      return [];
    }
    const byId = new Map(
      (await this._rows.byIds(ids)).map((r) => [
        String((r as Record<string, unknown>)[this._idField]),
        r,
      ]),
    );
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row === undefined ? [] : [row];
    });
  }

  /** The search field of a model field: the type named, or the one its kind gives. */
  private _searchSpec(field: OrmFieldModel, named: SearchFieldType | undefined): SearchFieldSpec {
    const isArray = field.kind === 'array';
    const value: OrmValueModel = isArray ? (field.item ?? { kind: 'unknown' }) : field;
    const type = named ?? this._typeOf(value);
    if (type === undefined || (isArray && !['text', 'keyword', 'number'].includes(type))) {
      throw new DeveloperError(
        'leyyo.orm.search-type',
        `${this.name}.${field.name} has a type no search field holds; name one with @Search(level, { type })`,
        {
          model: this.name,
          field: field.name,
          kind: field.kind,
          hint: 'A search field is text, keyword, number, boolean or date; arrays only of text, keyword or number, and a map or embedded value is none.',
          fix: `Name the type: @Search('middle', { type: 'keyword' }) on ${field.name}, or remove @Search from it.`,
        },
      );
    }
    return isArray ? { type, isArray: true } : { type };
  }

  private _typeOf(value: OrmValueModel): SearchFieldType | undefined {
    switch (value.kind) {
      case 'string':
        return value.values === undefined ? 'text' : 'keyword';
      case 'number':
      case 'integer':
        return 'number';
      case 'boolean':
        return 'boolean';
      case 'date':
        return 'date';
      case 'bigint':
      case 'array':
      case 'map':
      case 'embedded':
      case 'object':
      case 'unknown':
        return undefined;
    }
  }

  /** Whether a field is `@Secret`, `@Pii` or neither, by the pipes of `@leyyo/core` on it. */
  private _privacyOf(field: OrmFieldModel): 'secret' | 'pii' | undefined {
    const fqns = [...field.spec.pipes.values()].flat().map((p) => p.spec.fqn);
    return fqns.includes(SECRET_FQN) ? 'secret' : fqns.includes(PII_FQN) ? 'pii' : undefined;
  }

  private _searchValue(value: unknown, spec: SearchFieldSpec): SearchValue | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (spec.isArray === true) {
      return Array.isArray(value)
        ? spec.type === 'number'
          ? value.map(Number)
          : value.map(String)
        : undefined;
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
    switch (spec.type) {
      case 'number':
        return Number(value);
      case 'boolean':
        return Boolean(value);
      case 'text':
      case 'keyword':
      case 'date':
        return typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint'
          ? String(value)
          : undefined;
    }
  }
}
