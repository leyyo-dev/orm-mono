import { ormRelational } from '@leyyo/orm';
import type { EntitySchemaColumnOptions } from 'typeorm';

// The decorators are the base's (`ormRelational`), under TypeORM's names: `leyyo.orm.TypeormEntity`, ...
const decorators = ormRelational.create<Partial<EntitySchemaColumnOptions>>({
  prefix: 'Typeorm',
  own: 'Column',
});

/**
 * Makes a DTO class a TypeORM entity: `@TypeormEntity('users')`. Its `@Field`s are the columns,
 * except the fields of relations.
 */
export const TypeormEntity = decorators.entity;

/** The primary key: `@PrimaryKey({ generated: 'increment' })`. */
export const PrimaryKey = decorators.primaryKey;

/**
 * An index: on a field (`@Index({ isUnique: true })`), or on the class with `fields` for a
 * compound one; repeat it for several.
 */
export const Index = decorators.index;

/** The field holds the row of another entity this row refers to (a foreign key of this table). */
export const ManyToOne = decorators.manyToOne;

/** The field holds the rows of another entity that refer to this one; `inverse` is their field. */
export const OneToMany = decorators.oneToMany;

/**
 * The field holds rows of another entity through a join table, which the side with this
 * decorator owns; the other side gives `inverse` only.
 */
export const ManyToMany = decorators.manyToMany;

/** The field holds one row of another entity, with the foreign key in this table. */
export const OneToOne = decorators.oneToOne;

/**
 * TypeORM's own options of the field's column (`type`, `name`, `precision`, `default`, ...), for
 * what `@Field` and the validators do not say; they win over what the schema builder writes.
 */
export const Column = decorators.own;

/** Reads what the TypeORM decorators say: `typeormMeta.entity(User)`; `own` is `@Column`. */
export const typeormMeta = decorators.meta;
