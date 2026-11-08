import { builtin, registry, type AnyClass, type DecoratorDef } from '@leyyo/core';
import type { EntitySchemaColumnOptions } from 'typeorm';

/** What `@TypeormEntity` was given. */
export interface TypeormEntityOptions {
  /** The table; the class name in snake_case when missing. */
  readonly table?: string;
  /** The database schema of the table, e.g. `public`. */
  readonly schema?: string;
  /** The name of the entity; the class name when missing. */
  readonly name?: string;
}

/** What `@PrimaryKey` was given. */
export interface TypeormPrimaryKeyOptions {
  /** How the database makes the value; given by the application when missing. */
  readonly generated?: 'increment' | 'uuid';
}

/** What `@Index` was given, on a field or, with `fields`, on the class. */
export interface TypeormIndexOptions {
  /** The fields of a compound index, only on a class: `['tenant', 'at']`. */
  readonly fields?: readonly string[];
  readonly isUnique?: boolean;
  /** The name of the index; TypeORM makes one when missing. */
  readonly name?: string;
}

/** What a field does when the row it refers to is deleted. */
export type TypeormOnDelete = 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION';

/** What the relation decorators were given. */
export interface TypeormRelationOptions {
  /** The field of the target that points back, for `populate`-like joins in both directions. */
  readonly inverse?: string;
  /** What happens to this row when the target row is deleted (`many-to-one`). */
  readonly onDelete?: TypeormOnDelete;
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
export type TypeormRelationKind = 'many-to-one' | 'one-to-many' | 'many-to-many' | 'one-to-one';

/** A relation of a field, as the decorators keep it. */
export interface TypeormRelation extends TypeormRelationOptions {
  readonly kind: TypeormRelationKind;
  readonly target: () => AnyClass;
}

const CATEGORY = 'orm';

registry.defineCategory(CATEGORY);

const entityDef = builtin('leyyo.orm.TypeormEntity', () =>
  registry.define<TypeormEntityOptions>({
    fqn: 'leyyo.orm.TypeormEntity',
    targets: ['class'],
    category: CATEGORY,
  }),
);

const primaryDef = builtin('leyyo.orm.TypeormPrimaryKey', () =>
  registry.define<TypeormPrimaryKeyOptions>({
    fqn: 'leyyo.orm.TypeormPrimaryKey',
    targets: ['field'],
    category: CATEGORY,
  }),
);

const indexDef = builtin('leyyo.orm.TypeormIndex', () =>
  registry.define<TypeormIndexOptions>({
    fqn: 'leyyo.orm.TypeormIndex',
    targets: ['class', 'field'],
    repeat: 'multiple',
    category: CATEGORY,
  }),
);

const relationDef = builtin('leyyo.orm.TypeormRelation', () =>
  registry.define<TypeormRelation>({
    fqn: 'leyyo.orm.TypeormRelation',
    targets: ['field'],
    category: CATEGORY,
  }),
);

const columnDef = builtin('leyyo.orm.TypeormColumn', () =>
  registry.define<Partial<EntitySchemaColumnOptions>>({
    fqn: 'leyyo.orm.TypeormColumn',
    targets: ['field'],
    category: CATEGORY,
  }),
);

/**
 * Makes a DTO class a TypeORM entity: `@TypeormEntity('users')`. Its `@Field`s are the columns,
 * except the fields of relations.
 */
export const TypeormEntity = entityDef.factory(
  (table?: string, options: Omit<TypeormEntityOptions, 'table'> = {}) =>
    entityDef.decorate(table === undefined ? options : { ...options, table }),
);

/** The primary key: `@PrimaryKey({ generated: 'increment' })`. */
export const PrimaryKey = primaryDef.factory((options: TypeormPrimaryKeyOptions = {}) =>
  primaryDef.decorate(options),
);

/**
 * An index: on a field (`@Index({ isUnique: true })`), or on the class with `fields` for a
 * compound one; repeat it for several.
 */
export const Index = indexDef.factory((options: TypeormIndexOptions = {}) =>
  indexDef.decorate(options),
);

/** The field holds the row of another entity this row refers to (a foreign key of this table). */
export const ManyToOne = relationDef.factory(
  (target: () => AnyClass, options: TypeormRelationOptions = {}) =>
    relationDef.decorate({ ...options, kind: 'many-to-one', target }),
);

/** The field holds the rows of another entity that refer to this one; `inverse` is their field. */
export const OneToMany = relationDef.factory(
  (
    target: () => AnyClass,
    inverse: string,
    options: Omit<TypeormRelationOptions, 'inverse'> = {},
  ) => relationDef.decorate({ ...options, inverse, kind: 'one-to-many', target }),
);

/**
 * The field holds rows of another entity through a join table, which the side with this
 * decorator owns; the other side gives `inverse` only.
 */
export const ManyToMany = relationDef.factory(
  (target: () => AnyClass, options: TypeormRelationOptions = {}) =>
    relationDef.decorate({ ...options, kind: 'many-to-many', target }),
);

/** The field holds one row of another entity, with the foreign key in this table. */
export const OneToOne = relationDef.factory(
  (target: () => AnyClass, options: TypeormRelationOptions = {}) =>
    relationDef.decorate({ ...options, kind: 'one-to-one', target }),
);

/**
 * TypeORM's own options of the field's column (`type`, `name`, `precision`, `default`, ...), for
 * what `@Field` and the validators do not say; they win over what the schema builder writes.
 */
export const Column = columnDef.factory((options: Partial<EntitySchemaColumnOptions>) =>
  columnDef.decorate(options),
);

/** The options of a decorator on a class (`member` left out) or one of its fields. */
function optionsOf<O>(cls: AnyClass, def: DecoratorDef<O>, member?: string): readonly O[] {
  return registry
    .decoratorsOf(cls, { def })
    .filter((e) => e.member === member)
    .map((e) => e.options as O);
}

/** What the TypeORM decorators say about a class and its fields. */
export interface TypeormMeta {
  /** The options of `@TypeormEntity`; `undefined` for a class without it. */
  entity(cls: AnyClass): TypeormEntityOptions | undefined;
  /** The options of `@PrimaryKey` of a field. */
  primaryKey(cls: AnyClass, field: string): TypeormPrimaryKeyOptions | undefined;
  /** The indexes of the class (compound) or of a field. */
  indexes(cls: AnyClass, field?: string): readonly TypeormIndexOptions[];
  /** The relation of a field. */
  relation(cls: AnyClass, field: string): TypeormRelation | undefined;
  /** The options of `@Column` of a field. */
  column(cls: AnyClass, field: string): Partial<EntitySchemaColumnOptions> | undefined;
}

class TypeormMetaImpl implements TypeormMeta {
  entity(cls: AnyClass): TypeormEntityOptions | undefined {
    return optionsOf(cls, entityDef)[0];
  }

  primaryKey(cls: AnyClass, field: string): TypeormPrimaryKeyOptions | undefined {
    return optionsOf(cls, primaryDef, field)[0];
  }

  indexes(cls: AnyClass, field?: string): readonly TypeormIndexOptions[] {
    return optionsOf(cls, indexDef, field);
  }

  relation(cls: AnyClass, field: string): TypeormRelation | undefined {
    return optionsOf(cls, relationDef, field)[0];
  }

  column(cls: AnyClass, field: string): Partial<EntitySchemaColumnOptions> | undefined {
    return optionsOf(cls, columnDef, field)[0];
  }
}

/** Reads what the TypeORM decorators say: `typeormMeta.entity(User)`. */
export const typeormMeta: TypeormMeta = new TypeormMetaImpl();
