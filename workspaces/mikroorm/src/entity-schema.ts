import { randomUUID } from 'node:crypto';
import { DeveloperError, type AnyClass } from '@leyyo/core';
import { ormModel, type OrmFieldModel, type OrmRelation, type OrmValueModel } from '@leyyo/orm';
import { EntitySchema, type EntitySchemaMetadata } from '@mikro-orm/core';
import { mikroormMeta } from './decorators.ts';

/** The metadata of an entity schema, as the builder writes it. */
export type MikroormSchemaMetadata = EntitySchemaMetadata<Record<string, unknown>>;

/** A class name in snake_case: `OrderLine` → `order_line`. */
const snakeOf = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();

/** The kinds of the relations of MikroORM. */
const KINDS = {
  'many-to-one': 'm:1',
  'one-to-many': '1:m',
  'many-to-many': 'm:n',
  'one-to-one': '1:1',
} as const;

/** Builds MikroORM's `EntitySchema`s from DTO classes with `@Field` and the MikroORM decorators. */
export interface MikroormSchemaBuilder {
  /**
   * The metadata of the entity schema of a class: a property per `@Field` (arrays, maps,
   * embedded classes and objects as `json`), the limits of the validators, the primary key, the
   * indexes and the relations.
   * @throws {DeveloperError} `leyyo.orm.no-fields`, `leyyo.orm.mikroorm.not-an-entity`,
   * `leyyo.orm.mikroorm.no-primary-key`.
   */
  metadata(cls: AnyClass): MikroormSchemaMetadata;
  /** The entity schema of a class; the same class gives the same object. */
  of(cls: AnyClass): EntitySchema;
  /**
   * The field of the primary key of an entity class.
   * @throws {DeveloperError} `leyyo.orm.mikroorm.no-primary-key`.
   */
  primaryOf(cls: AnyClass): string;
}

class MikroormSchemaBuilderImpl implements MikroormSchemaBuilder {
  private readonly _schemas = new Map<AnyClass, EntitySchema>();

  of(cls: AnyClass): EntitySchema {
    let schema = this._schemas.get(cls);
    if (schema === undefined) {
      schema = new EntitySchema(this.metadata(cls));
      this._schemas.set(cls, schema);
    }
    return schema;
  }

  primaryOf(cls: AnyClass): string {
    const field = ormModel
      .fields(cls)
      .find((f) => mikroormMeta.primaryKey(cls, f.name) !== undefined);
    if (field === undefined) {
      throw new DeveloperError(
        'leyyo.orm.mikroorm.no-primary-key',
        `${cls.name} needs a field with @PrimaryKey`,
        {
          owner: cls.name,
          hint: 'Every entity needs a primary key, so its rows can be found, updated and related by id.',
          fix: "Mark the id field: @Field('leyyo.core.Integer') @PrimaryKey({ generated: 'increment' }) id!: number; (or generated: 'uuid', or none).",
        },
      );
    }
    return field.name;
  }

  metadata(cls: AnyClass): MikroormSchemaMetadata {
    const meta = mikroormMeta.entity(cls);
    if (meta === undefined) {
      throw new DeveloperError(
        'leyyo.orm.mikroorm.not-an-entity',
        `${cls.name} needs @MikroormEntity to be a MikroORM entity`,
        {
          owner: cls.name,
          hint: 'A MikroORM entity is built from a class marked with @MikroormEntity, which carries its table and name.',
          fix: `Mark the class: @MikroormEntity('${snakeOf(cls.name)}') class ${cls.name} { ... }, or remove it from .entities(...).`,
        },
      );
    }
    this.primaryOf(cls);
    const properties: Record<string, object> = {};
    const indexes: { properties: string[]; name?: string }[] = [];
    const uniques: { properties: string[]; name?: string }[] = [];
    for (const field of ormModel.fields(cls)) {
      const relation = mikroormMeta.relation(cls, field.name);
      properties[field.name] =
        relation === undefined ? this._property(cls, field) : this._relation(relation, field);
      for (const index of mikroormMeta.indexes(cls, field.name)) {
        (index.isUnique === true ? uniques : indexes).push({
          properties: [field.name],
          ...(index.name === undefined ? {} : { name: index.name }),
        });
      }
    }
    for (const index of mikroormMeta.indexes(cls)) {
      if (index.fields !== undefined) {
        (index.isUnique === true ? uniques : indexes).push({
          properties: [...index.fields],
          ...(index.name === undefined ? {} : { name: index.name }),
        });
      }
    }
    return {
      class: cls as never,
      name: meta.name ?? cls.name,
      tableName: meta.table ?? snakeOf(cls.name),
      ...(meta.schema === undefined ? {} : { schema: meta.schema }),
      properties: properties as never,
      ...(indexes.length === 0 ? {} : { indexes }),
      ...(uniques.length === 0 ? {} : { uniques }),
    };
  }

  private _property(cls: AnyClass, field: OrmFieldModel): object {
    const primary = mikroormMeta.primaryKey(cls, field.name);
    return Object.assign(
      {
        ...this._type(field),
        ...(field.isRequired ? {} : { nullable: true }),
        ...(primary === undefined
          ? {}
          : {
              primary: true,
              ...(primary.generated === 'increment' ? { autoincrement: true } : {}),
              ...(primary.generated === 'uuid'
                ? { type: 'uuid', onCreate: () => randomUUID() }
                : {}),
            }),
      },
      mikroormMeta.own(cls, field.name),
    );
  }

  /** The type of a value. */
  private _type(value: OrmValueModel): object {
    const values = value.values?.filter((v) => v !== null);
    switch (value.kind) {
      case 'string':
        if (values !== undefined) {
          return { enum: true, items: [...values] };
        }
        return value.maxLength === undefined
          ? { type: 'text' }
          : { type: 'string', length: value.maxLength };
      case 'integer':
        return { type: 'integer' };
      case 'number':
        return { type: 'double' };
      case 'bigint':
        return { type: 'bigint' };
      case 'boolean':
        return { type: 'boolean' };
      case 'date':
        return { type: 'datetime' };
      case 'array':
      case 'map':
      case 'embedded':
      case 'object':
      case 'unknown':
        return { type: 'json' };
    }
  }

  private _relation(relation: OrmRelation, field: OrmFieldModel): object {
    const target = relation.target();
    const kind = KINDS[relation.kind];
    const isOwner = relation.kind === 'many-to-one' || relation.kind === 'one-to-one';
    const inverse =
      relation.inverse === undefined
        ? {}
        : relation.kind === 'one-to-many' ||
            (relation.kind === 'many-to-many' && relation.isOwner !== true)
          ? { mappedBy: relation.inverse }
          : { inversedBy: relation.inverse };
    return {
      kind,
      entity: () => target,
      ...inverse,
      ...(relation.isEager === true ? { eager: true } : {}),
      ...(relation.isCascade === true ? { cascade: ['all'] } : {}),
      ...(relation.onDelete === undefined ? {} : { deleteRule: relation.onDelete.toLowerCase() }),
      ...(isOwner ? { nullable: !field.isRequired } : {}),
      ...(relation.kind === 'many-to-many' && (relation.isOwner ?? relation.inverse === undefined)
        ? { owner: true }
        : {}),
    };
  }
}

/** Builds the entity schemas of DTO classes: `mikroormSchemas.of(User)`. */
export const mikroormSchemas: MikroormSchemaBuilder = new MikroormSchemaBuilderImpl();
