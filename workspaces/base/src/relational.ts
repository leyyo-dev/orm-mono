import {
  builtin,
  registry,
  type AnyClass,
  type DecoratorDef,
  type DecoratorFactory,
  type UniversalDecorator,
} from '@leyyo/core';
import type { OrmOnDelete } from './orm-on-delete.ts';
import type { OrmRelationKind } from './orm-relation-kind.ts';

/** What the entity decorator (`@TypeormEntity`, `@MikroormEntity`) was given. */
export interface OrmEntityOptions {
  /** The table; the class name in snake_case when missing. */
  readonly table?: string;
  /** The database schema of the table, e.g. `public`. */
  readonly schema?: string;
  /** The name of the entity; the class name when missing. */
  readonly name?: string;
}

/** What `@PrimaryKey` was given. */
export interface OrmPrimaryKeyOptions {
  /** How the database makes the value; given by the application when missing. */
  readonly generated?: 'increment' | 'uuid';
}

/** What `@Index` was given, on a field or, with `fields`, on the class. */
export interface OrmIndexOptions {
  /** The fields of a compound index, only on a class: `['tenant', 'at']`. */
  readonly fields?: readonly string[];
  readonly isUnique?: boolean;
  /** The name of the index; the ORM makes one when missing. */
  readonly name?: string;
}

/** What the relation decorators were given. */
export interface OrmRelationOptions {
  /** The field of the target that points back, for `populate`-like joins in both directions. */
  readonly inverse?: string;
  /** What happens to this row when the target row is deleted (`many-to-one`). */
  readonly onDelete?: OrmOnDelete;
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

/** A relation of a field, as the decorators keep it. */
export interface OrmRelation extends OrmRelationOptions {
  readonly kind: OrmRelationKind;
  readonly target: () => AnyClass;
}

/** What the relational decorators of an adapter say about a class and its fields. */
export interface OrmRelationalMeta<N> {
  /** The options of the entity decorator; `undefined` for a class without it. */
  entity(cls: AnyClass): OrmEntityOptions | undefined;
  /** The options of `@PrimaryKey` of a field. */
  primaryKey(cls: AnyClass, field: string): OrmPrimaryKeyOptions | undefined;
  /** The indexes of the class (compound) or of a field. */
  indexes(cls: AnyClass, field?: string): readonly OrmIndexOptions[];
  /** The relation of a field. */
  relation(cls: AnyClass, field: string): OrmRelation | undefined;
  /** The ORM's own options of a field (`@Column` of TypeORM, `@Property` of MikroORM). */
  own(cls: AnyClass, field: string): N | undefined;
}

/** A decorator factory of the registry. */
type Factory<F extends (...args: never[]) => UniversalDecorator, O> = F &
  DecoratorFactory<DecoratorDef<O>>;

/**
 * The decorators of an adapter whose entities are DTO classes with relations (TypeORM, MikroORM);
 * the adapter exports each under its own name. `N` is the ORM's own options of a field.
 */
export interface OrmRelationalDecorators<N> {
  /** Makes a DTO class an entity: `@TypeormEntity('users')`. */
  readonly entity: Factory<
    (table?: string, options?: Omit<OrmEntityOptions, 'table'>) => UniversalDecorator,
    OrmEntityOptions
  >;
  /** The primary key: `@PrimaryKey({ generated: 'increment' })`. */
  readonly primaryKey: Factory<
    (options?: OrmPrimaryKeyOptions) => UniversalDecorator,
    OrmPrimaryKeyOptions
  >;
  /** An index, on a field or, with `fields`, on the class; repeat it for several. */
  readonly index: Factory<(options?: OrmIndexOptions) => UniversalDecorator, OrmIndexOptions>;
  /** The field holds the row of another entity this row refers to. */
  readonly manyToOne: Factory<
    (target: () => AnyClass, options?: OrmRelationOptions) => UniversalDecorator,
    OrmRelation
  >;
  /** The field holds the rows of another entity that refer to this one; `inverse` is their field. */
  readonly oneToMany: Factory<
    (
      target: () => AnyClass,
      inverse: string,
      options?: Omit<OrmRelationOptions, 'inverse'>,
    ) => UniversalDecorator,
    OrmRelation
  >;
  /** The field holds rows of another entity through a join table. */
  readonly manyToMany: Factory<
    (target: () => AnyClass, options?: OrmRelationOptions) => UniversalDecorator,
    OrmRelation
  >;
  /** The field holds one row of another entity, with the foreign key in this table. */
  readonly oneToOne: Factory<
    (target: () => AnyClass, options?: OrmRelationOptions) => UniversalDecorator,
    OrmRelation
  >;
  /** The ORM's own options of the field (`@Column`, `@Property`). */
  readonly own: Factory<(options: N) => UniversalDecorator, N>;
  /** Reads what the decorators say. */
  readonly meta: OrmRelationalMeta<N>;
}

/** The names of an adapter's decorators: `leyyo.orm.{prefix}Entity`, `leyyo.orm.{prefix}{own}`. */
export interface OrmRelationalNames {
  /** The adapter's prefix: `Typeorm`. */
  readonly prefix: string;
  /** The name of the decorator of the ORM's own field options: `Column`. */
  readonly own: string;
}

/**
 * Makes the relational decorators of an adapter; each adapter calls it once, at import.
 * @internal
 */
export interface OrmRelationalTool {
  /** The decorators of an adapter, defined once per process under its names. */
  create<N>(names: OrmRelationalNames): OrmRelationalDecorators<N>;
}

const CATEGORY = 'orm';

class OrmRelationalMetaImpl<N> implements OrmRelationalMeta<N> {
  constructor(
    private readonly _entity: DecoratorDef<OrmEntityOptions>,
    private readonly _primary: DecoratorDef<OrmPrimaryKeyOptions>,
    private readonly _index: DecoratorDef<OrmIndexOptions>,
    private readonly _relation: DecoratorDef<OrmRelation>,
    private readonly _own: DecoratorDef<N>,
  ) {}

  entity(cls: AnyClass): OrmEntityOptions | undefined {
    return this._optionsOf(cls, this._entity)[0];
  }

  primaryKey(cls: AnyClass, field: string): OrmPrimaryKeyOptions | undefined {
    return this._optionsOf(cls, this._primary, field)[0];
  }

  indexes(cls: AnyClass, field?: string): readonly OrmIndexOptions[] {
    return this._optionsOf(cls, this._index, field);
  }

  relation(cls: AnyClass, field: string): OrmRelation | undefined {
    return this._optionsOf(cls, this._relation, field)[0];
  }

  own(cls: AnyClass, field: string): N | undefined {
    return this._optionsOf(cls, this._own, field)[0];
  }

  /** The options of a decorator on a class (`member` left out) or one of its fields. */
  private _optionsOf<O>(cls: AnyClass, def: DecoratorDef<O>, member?: string): readonly O[] {
    return registry
      .decoratorsOf(cls, { def })
      .filter((e) => e.member === member)
      .map((e) => e.options as O);
  }
}

class OrmRelationalToolImpl implements OrmRelationalTool {
  create<N>({ prefix, own }: OrmRelationalNames): OrmRelationalDecorators<N> {
    registry.defineCategory(CATEGORY);
    const entityDef = this._define<OrmEntityOptions, 'class'>(`${prefix}Entity`, ['class']);
    const primaryDef = this._define<OrmPrimaryKeyOptions, 'field'>(`${prefix}PrimaryKey`, [
      'field',
    ]);
    const indexDef = this._define<OrmIndexOptions, 'class' | 'field'>(
      `${prefix}Index`,
      ['class', 'field'],
      true,
    );
    const relationDef = this._define<OrmRelation, 'field'>(`${prefix}Relation`, ['field']);
    const ownDef = this._define<N, 'field'>(`${prefix}${own}`, ['field']);
    const relation = (kind: OrmRelationKind) =>
      relationDef.factory((target: () => AnyClass, options: OrmRelationOptions = {}) =>
        relationDef.decorate({ ...options, kind, target }),
      );
    return {
      entity: entityDef.factory((table?: string, options: Omit<OrmEntityOptions, 'table'> = {}) =>
        entityDef.decorate(table === undefined ? options : { ...options, table }),
      ),
      primaryKey: primaryDef.factory((options: OrmPrimaryKeyOptions = {}) =>
        primaryDef.decorate(options),
      ),
      index: indexDef.factory((options: OrmIndexOptions = {}) => indexDef.decorate(options)),
      manyToOne: relation('many-to-one'),
      oneToMany: relationDef.factory(
        (
          target: () => AnyClass,
          inverse: string,
          options: Omit<OrmRelationOptions, 'inverse'> = {},
        ) => relationDef.decorate({ ...options, inverse, kind: 'one-to-many', target }),
      ),
      manyToMany: relation('many-to-many'),
      oneToOne: relation('one-to-one'),
      own: ownDef.factory((options: N) => ownDef.decorate(options)),
      meta: new OrmRelationalMetaImpl<N>(entityDef, primaryDef, indexDef, relationDef, ownDef),
    };
  }

  /** A decorator of the `orm` category, `leyyo.orm.{name}`, defined once per process. */
  private _define<O, K extends 'class' | 'field'>(
    name: string,
    targets: readonly K[],
    isRepeated = false,
  ): DecoratorDef<O, K> {
    const fqn = `leyyo.orm.${name}`;
    return builtin(fqn, () =>
      registry.define<O, K>({
        fqn,
        targets: [...targets],
        category: CATEGORY,
        ...(isRepeated ? { repeat: 'multiple' as const } : {}),
      }),
    );
  }
}

/**
 * Makes the relational decorators of an adapter (TypeORM, MikroORM); only the adapters of
 * leyyo/orm-mono call it.
 * @internal
 */
export const ormRelational: OrmRelationalTool = new OrmRelationalToolImpl();
