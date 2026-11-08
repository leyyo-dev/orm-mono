import { builtin, registry, type AnyClass, type DecoratorDef } from '@leyyo/core';
import type { PairKey, SearchLevel } from '@leyyo/entity-types';
import type { SearchFieldType } from '@leyyo/search';

const CATEGORY = 'orm';

registry.defineCategory(CATEGORY);

const inPairDef = builtin('leyyo.orm.InPair', () =>
  registry.define<{ readonly key: PairKey }>({
    fqn: 'leyyo.orm.InPair',
    targets: ['field'],
    category: CATEGORY,
  }),
);

/** What `@Search` was given. */
export interface OrmSearchOptions {
  /** The type of the field in the index; taken from the field when missing. */
  readonly type?: SearchFieldType;
}

/** What `@Search` keeps on a field. */
export interface OrmSearchField extends OrmSearchOptions {
  readonly level: SearchLevel;
}

const searchDef = builtin('leyyo.orm.Search', () =>
  registry.define<OrmSearchField>({
    fqn: 'leyyo.orm.Search',
    targets: ['field'],
    category: CATEGORY,
  }),
);

const searchIndexDef = builtin('leyyo.orm.SearchIndex', () =>
  registry.define<{ readonly name: string }>({
    fqn: 'leyyo.orm.SearchIndex',
    targets: ['class'],
    category: CATEGORY,
  }),
);

/**
 * The field fills a key of the model's pair (`{ id, name, icon, color, bgColor, url }`):
 * `@InPair('name')`. Without a `name` field the pair's name is the id.
 */
export const InPair = inPairDef.factory((key: PairKey = 'name') => inPairDef.decorate({ key }));

/**
 * The field goes into the model's search index at a level, as in leyyo/entity-mono:
 * `@Search('high')` (names, codes), `@Search('middle')`. The pair search looks at the `high` and
 * `middle` texts only; `search` sees every text of the model, and filters and sorts these fields.
 * The type in the index comes from the field (`text` for texts, `keyword` for a union of
 * literals, `number`, `boolean`, `date`), or `@Search('middle', { type: 'keyword' })` names it.
 */
export const Search = searchDef.factory((level: SearchLevel, options: OrmSearchOptions = {}) =>
  searchDef.decorate({ ...options, level }),
);

/**
 * The name of the model's search index, snake_case: `@SearchIndex('notes')`; the class name in
 * snake_case without it.
 */
export const SearchIndex = searchIndexDef.factory((name: string) =>
  searchIndexDef.decorate({ name }),
);

/** The options of a decorator on a class (`member` left out) or one of its fields. */
function optionsOf<O>(cls: AnyClass, def: DecoratorDef<O>, member?: string): readonly O[] {
  return registry
    .decoratorsOf(cls, { def })
    .filter((e) => e.member === member)
    .map((e) => e.options as O);
}

/** What the pair and search decorators say about a model class. */
export interface OrmMeta {
  /** The pair keys of the fields: `{ name: 'title', icon: 'kind' }`. */
  pairFields(cls: AnyClass, fields: readonly string[]): Partial<Record<PairKey, string>>;
  /** The fields with `@Search`, with their level and the type each names, if any. */
  searchFields(cls: AnyClass, fields: readonly string[]): ReadonlyMap<string, OrmSearchField>;
  /** The name `@SearchIndex` gives, if any. */
  searchIndex(cls: AnyClass): string | undefined;
}

class OrmMetaImpl implements OrmMeta {
  pairFields(cls: AnyClass, fields: readonly string[]): Partial<Record<PairKey, string>> {
    const keys: Partial<Record<PairKey, string>> = {};
    for (const field of fields) {
      const [options] = optionsOf(cls, inPairDef, field);
      if (options !== undefined) {
        keys[options.key] = field;
      }
    }
    return keys;
  }

  searchFields(cls: AnyClass, fields: readonly string[]): ReadonlyMap<string, OrmSearchField> {
    const found = new Map<string, OrmSearchField>();
    for (const field of fields) {
      const [options] = optionsOf(cls, searchDef, field);
      if (options !== undefined) {
        found.set(field, options);
      }
    }
    return found;
  }

  searchIndex(cls: AnyClass): string | undefined {
    return optionsOf(cls, searchIndexDef)[0]?.name;
  }
}

/** Reads what the pair and search decorators say: `ormMeta.pairFields(Note, fields)`. */
export const ormMeta: OrmMeta = new OrmMetaImpl();
