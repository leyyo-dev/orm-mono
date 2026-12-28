import { builtin, registry, type AnyClass, type DecoratorDef } from '@leyyo/core';
import type { SchemaOptions, SchemaTypeOptions } from 'mongoose';
import { FQN } from './leyyo/namespace.ts';

/** What `@MongooseModel` was given. */
export interface MongooseModelOptions {
  /** The collection; Mongoose's plural of the model name when missing. */
  readonly collection?: string;
  /** The name of the model; the class name when missing. */
  readonly name?: string;
  /** Mongoose's own options of the schema (`timestamps`, `versionKey`, ...); `collection` wins. */
  readonly schema?: SchemaOptions;
}

/** What `@Index` was given, on a field or, with `fields`, on the class. */
export interface MongooseIndexOptions {
  /** The fields of a compound index and their order, only on a class: `{ tenant: 1, at: -1 }`. */
  readonly fields?: Readonly<Record<string, 1 | -1>>;
  readonly isUnique?: boolean;
  /** Leaves out the documents without the field. */
  readonly isSparse?: boolean;
  /** Removes a document this long after the date in the field (a TTL index). */
  readonly expiresMs?: number;
}

/** What `@Ref` was given: the class whose model the field refers to. */
interface MongooseRefOptions {
  readonly target: () => AnyClass;
}

const CATEGORY = 'orm';

registry.defineCategory(CATEGORY);

const modelDef = builtin(FQN.of('MongooseModel'), () =>
  registry.define<MongooseModelOptions, 'class'>({
    fqn: FQN.of('MongooseModel'),
    targets: ['class'],
    category: CATEGORY,
  }),
);

const indexDef = builtin(FQN.of('MongooseIndex'), () =>
  registry.define<MongooseIndexOptions, 'class' | 'field'>({
    fqn: FQN.of('MongooseIndex'),
    targets: ['class', 'field'],
    repeat: 'multiple',
    category: CATEGORY,
  }),
);

const refDef = builtin(FQN.of('MongooseRef'), () =>
  registry.define<MongooseRefOptions, 'field'>({
    fqn: FQN.of('MongooseRef'),
    targets: ['field'],
    category: CATEGORY,
  }),
);

const propDef = builtin(FQN.of('MongooseProp'), () =>
  registry.define<SchemaTypeOptions<unknown>>({
    fqn: FQN.of('MongooseProp'),
    targets: ['field'],
    category: CATEGORY,
  }),
);

/**
 * Makes a DTO class a Mongoose model: `@MongooseModel('users', { schema: { timestamps: true } })`.
 * Its `@Field`s are the paths of the schema.
 */
export const MongooseModel = modelDef.factory(
  (collection?: string, options: Omit<MongooseModelOptions, 'collection'> = {}) =>
    modelDef.decorate(collection === undefined ? options : { ...options, collection }),
);

/**
 * An index: on a field (`@Index({ isUnique: true })`), or on the class with `fields` for a
 * compound one; repeat it for several.
 */
export const Index = indexDef.factory((options: MongooseIndexOptions = {}) =>
  indexDef.decorate(options),
);

/**
 * The field holds the `_id` of a document of another model, which `populate` reads:
 * `@Field('leyyo.core.PlainText') @Ref(() => User) owner!: string`.
 */
export const Ref = refDef.factory((target: () => AnyClass) => refDef.decorate({ target }));

/**
 * Mongoose's own options of the field's schema type (`select`, `immutable`, `get`, `alias`, ...),
 * for what `@Field` and the validators do not say; they win over what the schema builder writes.
 */
export const Prop = propDef.factory((options: SchemaTypeOptions<unknown>) =>
  propDef.decorate(options),
);

/** The options of a decorator on a class (`member` left out) or one of its fields. */
function optionsOf<O>(cls: AnyClass, def: DecoratorDef<O>, member?: string): readonly O[] {
  return registry
    .decoratorsOf(cls, { def })
    .filter((e) => e.member === member)
    .map((e) => e.options as O);
}

/** What the Mongoose decorators say about a class and its fields. */
export interface MongooseMeta {
  /** The options of `@MongooseModel`; `undefined` for a class without it. */
  model(cls: AnyClass): MongooseModelOptions | undefined;
  /** The indexes of the class (compound) or of a field. */
  indexes(cls: AnyClass, field?: string): readonly MongooseIndexOptions[];
  /** The class a field refers to with `@Ref`. */
  ref(cls: AnyClass, field: string): AnyClass | undefined;
  /** The options of `@Prop` of a field. */
  prop(cls: AnyClass, field: string): SchemaTypeOptions<unknown> | undefined;
}

class MongooseMetaImpl implements MongooseMeta {
  model(cls: AnyClass): MongooseModelOptions | undefined {
    return optionsOf(cls, modelDef)[0];
  }

  indexes(cls: AnyClass, field?: string): readonly MongooseIndexOptions[] {
    return optionsOf(cls, indexDef, field);
  }

  ref(cls: AnyClass, field: string): AnyClass | undefined {
    return optionsOf(cls, refDef, field)[0]?.target();
  }

  prop(cls: AnyClass, field: string): SchemaTypeOptions<unknown> | undefined {
    return optionsOf(cls, propDef, field)[0];
  }
}

/** Reads what the Mongoose decorators say: `mongooseMeta.model(User)`. */
export const mongooseMeta: MongooseMeta = new MongooseMetaImpl();
