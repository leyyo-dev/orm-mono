import { builtin, registry, type AnyClass, type DecoratorDef } from '@leyyo/core';
import type { ModelAttributeColumnOptions, ModelOptions } from 'sequelize';

/** What `@SequelizeModel` was given. */
export interface SequelizeModelOptions {
  /** The table; the class name in snake_case when missing. */
  readonly table?: string;
  /** The name of the model; the class name when missing. */
  readonly name?: string;
  /** Sequelize's own options of the model (`timestamps`, `paranoid`, `schema`, ...). */
  readonly model?: Omit<ModelOptions, 'tableName' | 'modelName' | 'sequelize' | 'indexes'>;
}

/** What `@PrimaryKey` was given. */
export interface SequelizePrimaryKeyOptions {
  /** How the value is made; given by the application when missing. */
  readonly generated?: 'increment' | 'uuid';
}

/** What `@Index` was given, on a field or, with `fields`, on the class. */
export interface SequelizeIndexOptions {
  /** The fields of a compound index, only on a class: `['tenant', 'at']`. */
  readonly fields?: readonly string[];
  readonly isUnique?: boolean;
  readonly name?: string;
}

/** What a row does when the row it refers to is deleted. */
export type SequelizeOnDelete = 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION';

/** What the association decorators were given. */
export interface SequelizeAssociationOptions {
  /** The foreign key; Sequelize's default (`authorId`) when missing. */
  readonly foreignKey?: string;
  /** What happens to this row when the row it refers to is deleted. */
  readonly onDelete?: SequelizeOnDelete;
  /** The join table of a `belongs-to-many`. */
  readonly through?: string;
}

/** The kind of an association. */
export type SequelizeAssociationKind = 'belongs-to' | 'has-one' | 'has-many' | 'belongs-to-many';

/** An association of a field, as the decorators keep it; the field name is its `as`. */
export interface SequelizeAssociation extends SequelizeAssociationOptions {
  readonly kind: SequelizeAssociationKind;
  readonly target: () => AnyClass;
}

const CATEGORY = 'orm';

registry.defineCategory(CATEGORY);

const modelDef = builtin('leyyo.orm.SequelizeModel', () =>
  registry.define<SequelizeModelOptions>({
    fqn: 'leyyo.orm.SequelizeModel',
    targets: ['class'],
    category: CATEGORY,
  }),
);

const primaryDef = builtin('leyyo.orm.SequelizePrimaryKey', () =>
  registry.define<SequelizePrimaryKeyOptions>({
    fqn: 'leyyo.orm.SequelizePrimaryKey',
    targets: ['field'],
    category: CATEGORY,
  }),
);

const indexDef = builtin('leyyo.orm.SequelizeIndex', () =>
  registry.define<SequelizeIndexOptions>({
    fqn: 'leyyo.orm.SequelizeIndex',
    targets: ['class', 'field'],
    repeat: 'multiple',
    category: CATEGORY,
  }),
);

const associationDef = builtin('leyyo.orm.SequelizeAssociation', () =>
  registry.define<SequelizeAssociation>({
    fqn: 'leyyo.orm.SequelizeAssociation',
    targets: ['field'],
    category: CATEGORY,
  }),
);

const attributeDef = builtin('leyyo.orm.SequelizeAttribute', () =>
  registry.define<Partial<ModelAttributeColumnOptions>>({
    fqn: 'leyyo.orm.SequelizeAttribute',
    targets: ['field'],
    category: CATEGORY,
  }),
);

/**
 * Makes a DTO class a Sequelize model, defined with `define()`: `@SequelizeModel('notes')`. Its
 * `@Field`s are the attributes, except the fields of associations.
 */
export const SequelizeModel = modelDef.factory(
  (table?: string, options: Omit<SequelizeModelOptions, 'table'> = {}) =>
    modelDef.decorate(table === undefined ? options : { ...options, table }),
);

/** The primary key: `@PrimaryKey({ generated: 'increment' })`. */
export const PrimaryKey = primaryDef.factory((options: SequelizePrimaryKeyOptions = {}) =>
  primaryDef.decorate(options),
);

/** An index of a field, or a compound one on the class with `fields`; repeat it for several. */
export const Index = indexDef.factory((options: SequelizeIndexOptions = {}) =>
  indexDef.decorate(options),
);

/** The field holds the row this row refers to; the foreign key is in this table. */
export const BelongsTo = associationDef.factory(
  (target: () => AnyClass, options: SequelizeAssociationOptions = {}) =>
    associationDef.decorate({ ...options, kind: 'belongs-to', target }),
);

/** The field holds the row that refers to this one; the foreign key is in its table. */
export const HasOne = associationDef.factory(
  (target: () => AnyClass, options: SequelizeAssociationOptions = {}) =>
    associationDef.decorate({ ...options, kind: 'has-one', target }),
);

/** The field holds the rows that refer to this one; the foreign key is in their table. */
export const HasMany = associationDef.factory(
  (target: () => AnyClass, options: SequelizeAssociationOptions = {}) =>
    associationDef.decorate({ ...options, kind: 'has-many', target }),
);

/** The field holds rows through a join table (`through`). */
export const BelongsToMany = associationDef.factory(
  (target: () => AnyClass, options: SequelizeAssociationOptions & { readonly through: string }) =>
    associationDef.decorate({ ...options, kind: 'belongs-to-many', target }),
);

/**
 * Sequelize's own options of the field's attribute (`type`, `field`, `defaultValue`,
 * `validate`, ...); they win over what the builder writes.
 */
export const Attribute = attributeDef.factory((options: Partial<ModelAttributeColumnOptions>) =>
  attributeDef.decorate(options),
);

/** The options of a decorator on a class (`member` left out) or one of its fields. */
function optionsOf<O>(cls: AnyClass, def: DecoratorDef<O>, member?: string): readonly O[] {
  return registry
    .decoratorsOf(cls, { def })
    .filter((e) => e.member === member)
    .map((e) => e.options as O);
}

/** What the Sequelize decorators say about a class and its fields. */
export interface SequelizeMeta {
  /** The options of `@SequelizeModel`; `undefined` for a class without it. */
  model(cls: AnyClass): SequelizeModelOptions | undefined;
  /** The options of `@PrimaryKey` of a field. */
  primaryKey(cls: AnyClass, field: string): SequelizePrimaryKeyOptions | undefined;
  /** The indexes of the class (compound) or of a field. */
  indexes(cls: AnyClass, field?: string): readonly SequelizeIndexOptions[];
  /** The association of a field. */
  association(cls: AnyClass, field: string): SequelizeAssociation | undefined;
  /** The options of `@Attribute` of a field. */
  attribute(cls: AnyClass, field: string): Partial<ModelAttributeColumnOptions> | undefined;
}

class SequelizeMetaImpl implements SequelizeMeta {
  model(cls: AnyClass): SequelizeModelOptions | undefined {
    return optionsOf(cls, modelDef)[0];
  }

  primaryKey(cls: AnyClass, field: string): SequelizePrimaryKeyOptions | undefined {
    return optionsOf(cls, primaryDef, field)[0];
  }

  indexes(cls: AnyClass, field?: string): readonly SequelizeIndexOptions[] {
    return optionsOf(cls, indexDef, field);
  }

  association(cls: AnyClass, field: string): SequelizeAssociation | undefined {
    return optionsOf(cls, associationDef, field)[0];
  }

  attribute(cls: AnyClass, field: string): Partial<ModelAttributeColumnOptions> | undefined {
    return optionsOf(cls, attributeDef, field)[0];
  }
}

/** Reads what the Sequelize decorators say: `sequelizeMeta.model(User)`. */
export const sequelizeMeta: SequelizeMeta = new SequelizeMetaImpl();
