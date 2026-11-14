import { ormRelational } from '@leyyo/orm';
import type { PropertyOptions } from '@mikro-orm/core';

// The decorators are the base's (`ormRelational`), under MikroORM's names: `leyyo.orm.MikroormEntity`, ...
const decorators = ormRelational.create<Partial<PropertyOptions<unknown>>>({
  prefix: 'Mikroorm',
  own: 'Property',
});

/**
 * Makes a DTO class a MikroORM entity: `@MikroormEntity('users')`. Its `@Field`s are the properties,
 * except the fields of relations.
 */
export const MikroormEntity = decorators.entity;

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
 * MikroORM's own options of the field's property (`type`, `name`, `precision`, `default`, ...),
 * for what `@Field` and the validators do not say; they win over what the schema builder writes.
 */
export const Property = decorators.own;

/** Reads what the MikroORM decorators say: `mikroormMeta.entity(User)`; `own` is `@Property`. */
export const mikroormMeta = decorators.meta;
