import { builtin, registry, type AnyClass, type DecoratorDef } from '@leyyo/core';
import type { PropertyOptions } from '@mikro-orm/core';

/** What `@MikroormEntity` was given. */
export interface MikroormEntityOptions {
  /** The table; the class name in snake_case when missing. */
  readonly table?: string;
  /** The database schema of the table, e.g. `public`. */
  readonly schema?: string;
  /** The name of the entity; the class name when missing. */
  readonly name?: string;
}

/** What `@PrimaryKey` was given. */
export interface MikroormPrimaryKeyOptions {
  /** How the database makes the value; given by the application when missing. */
  readonly generated?: 'increment' | 'uuid';
}

/** What `@Index` was given, on a field or, with `fields`, on the class. */
export interface MikroormIndexOptions {
  /** The fields of a compound index, only on a class: `['tenant', 'at']`. */
  readonly fields?: readonly string[];
  readonly isUnique?: boolean;
  /** The name of the index; MikroORM makes one when missing. */
  readonly name?: string;
}

/** What a field does when the row it refers to is deleted. */
export type MikroormOnDelete = 'cascade' | 'set null' | 'no action';

/** What the relation decorators were given. */
export interface MikroormRelationOptions {
  /** The field of the target that points back, for `populate`-like joins in both directions. */
  readonly inverse?: string;
  /** What happens to this row when the target row is deleted (`many-to-one`). */
  readonly onDelete?: MikroormOnDelete;
  /** Loads the relation with the row every time. */
  readonly isEager?: boolean;
  /** Saves new and changed targets together with the row. */
  readonly isCascade?: boolean;
  /**
   * The side of a `many-to-many` that owns the join table; by default the side without
   * `inverse`, so a relation known from both sides sets it on one of them.
   */
  readonly isOwner?: boolean;
}

/** The kind of a relation. */
export type MikroormRelationKind = 'many-to-one' | 'one-to-many' | 'many-to-many' | 'one-to-one';

/** A relation of a field, as the decorators keep it. */
export interface MikroormRelation extends MikroormRelationOptions {
  readonly kind: MikroormRelationKind;
  readonly target: () => AnyClass;
}

const CATEGORY = 'orm';

registry.defineCategory(CATEGORY);

const entityDef = builtin('leyyo.orm.MikroormEntity', () =>
  registry.define<MikroormEntityOptions>({
    fqn: 'leyyo.orm.MikroormEntity',
    targets: ['class'],
    category: CATEGORY,
  }),
);

const primaryDef = builtin('leyyo.orm.MikroormPrimaryKey', () =>
  registry.define<MikroormPrimaryKeyOptions>({
    fqn: 'leyyo.orm.MikroormPrimaryKey',
    targets: ['field'],
    category: CATEGORY,
  }),
);

const indexDef = builtin('leyyo.orm.MikroormIndex', () =>
  registry.define<MikroormIndexOptions>({
    fqn: 'leyyo.orm.MikroormIndex',
    targets: ['class', 'field'],
    repeat: 'multiple',
    category: CATEGORY,
  }),
);

const relationDef = builtin('leyyo.orm.MikroormRelation', () =>
  registry.define<MikroormRelation>({
    fqn: 'leyyo.orm.MikroormRelation',
    targets: ['field'],
    category: CATEGORY,
  }),
);

const propertyDef = builtin('leyyo.orm.MikroormProperty', () =>
  registry.define<Partial<PropertyOptions<unknown>>>({
    fqn: 'leyyo.orm.MikroormProperty',
    targets: ['field'],
    category: CATEGORY,
  }),
);

/**
 * Makes a DTO class a MikroORM entity: `@MikroormEntity('users')`. Its `@Field`s are the properties,
 * except the fields of relations.
 */
export const MikroormEntity = entityDef.factory(
  (table?: string, options: Omit<MikroormEntityOptions, 'table'> = {}) =>
    entityDef.decorate(table === undefined ? options : { ...options, table }),
);

/** The primary key: `@PrimaryKey({ generated: 'increment' })`. */
export const PrimaryKey = primaryDef.factory((options: MikroormPrimaryKeyOptions = {}) =>
  primaryDef.decorate(options),
);

/**
 * An index: on a field (`@Index({ isUnique: true })`), or on the class with `fields` for a
 * compound one; repeat it for several.
 */
export const Index = indexDef.factory((options: MikroormIndexOptions = {}) =>
  indexDef.decorate(options),
);

/** The field holds the row of another entity this row refers to (a foreign key of this table). */
export const ManyToOne = relationDef.factory(
  (target: () => AnyClass, options: MikroormRelationOptions = {}) =>
    relationDef.decorate({ ...options, kind: 'many-to-one', target }),
);

/** The field holds the rows of another entity that refer to this one; `inverse` is their field. */
export const OneToMany = relationDef.factory(
  (
    target: () => AnyClass,
    inverse: string,
    options: Omit<MikroormRelationOptions, 'inverse'> = {},
  ) => relationDef.decorate({ ...options, inverse, kind: 'one-to-many', target }),
);

/**
 * The field holds rows of another entity through a join table, which the side with this
 * decorator owns; the other side gives `inverse` only.
 */
export const ManyToMany = relationDef.factory(
  (target: () => AnyClass, options: MikroormRelationOptions = {}) =>
    relationDef.decorate({ ...options, kind: 'many-to-many', target }),
);

/** The field holds one row of another entity, with the foreign key in this table. */
export const OneToOne = relationDef.factory(
  (target: () => AnyClass, options: MikroormRelationOptions = {}) =>
    relationDef.decorate({ ...options, kind: 'one-to-one', target }),
);

/**
 * MikroORM's own options of the field's property (`type`, `name`, `precision`, `default`, ...), for
 * what `@Field` and the validators do not say; they win over what the schema builder writes.
 */
export const Property = propertyDef.factory((options: Partial<PropertyOptions<unknown>>) =>
  propertyDef.decorate(options),
);

/** The options of a decorator on a class (`member` left out) or one of its fields. */
function optionsOf<O>(cls: AnyClass, def: DecoratorDef<O>, member?: string): readonly O[] {
  return registry
    .decoratorsOf(cls, { def })
    .filter((e) => e.member === member)
    .map((e) => e.options as O);
}

/** What the MikroORM decorators say about a class and its fields. */
export interface MikroormMeta {
  /** The options of `@MikroormEntity`; `undefined` for a class without it. */
  entity(cls: AnyClass): MikroormEntityOptions | undefined;
  /** The options of `@PrimaryKey` of a field. */
  primaryKey(cls: AnyClass, field: string): MikroormPrimaryKeyOptions | undefined;
  /** The indexes of the class (compound) or of a field. */
  indexes(cls: AnyClass, field?: string): readonly MikroormIndexOptions[];
  /** The relation of a field. */
  relation(cls: AnyClass, field: string): MikroormRelation | undefined;
  /** The options of `@Property` of a field. */
  property(cls: AnyClass, field: string): Partial<PropertyOptions<unknown>> | undefined;
}

class MikroormMetaImpl implements MikroormMeta {
  entity(cls: AnyClass): MikroormEntityOptions | undefined {
    return optionsOf(cls, entityDef)[0];
  }

  primaryKey(cls: AnyClass, field: string): MikroormPrimaryKeyOptions | undefined {
    return optionsOf(cls, primaryDef, field)[0];
  }

  indexes(cls: AnyClass, field?: string): readonly MikroormIndexOptions[] {
    return optionsOf(cls, indexDef, field);
  }

  relation(cls: AnyClass, field: string): MikroormRelation | undefined {
    return optionsOf(cls, relationDef, field)[0];
  }

  property(cls: AnyClass, field: string): Partial<PropertyOptions<unknown>> | undefined {
    return optionsOf(cls, propertyDef, field)[0];
  }
}

/** Reads what the MikroORM decorators say: `mikroormMeta.entity(User)`. */
export const mikroormMeta: MikroormMeta = new MikroormMetaImpl();
