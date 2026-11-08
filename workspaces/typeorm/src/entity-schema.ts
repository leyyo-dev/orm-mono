import { DeveloperError, type AnyClass } from '@leyyo/core';
import { ormModel, type OrmFieldModel, type OrmValueModel } from '@leyyo/orm';
import {
  EntitySchema,
  type EntitySchemaColumnOptions,
  type EntitySchemaIndexOptions,
  type EntitySchemaOptions,
  type EntitySchemaRelationOptions,
  type ColumnType,
  type ValueTransformer,
} from 'typeorm';
import { typeormMeta, type TypeormRelation } from './decorators.ts';

/** A `bigint` column comes from PostgreSQL as text; it goes back to a `bigint`. */
const BIGINT: ValueTransformer = {
  to: (value: unknown) => value,
  from: (value: unknown) => (typeof value === 'string' ? BigInt(value) : value),
};

/** Scalar kinds a PostgreSQL array column can hold, with their column type. */
const ARRAY_TYPES: Readonly<Partial<Record<OrmValueModel['kind'], ColumnType>>> = {
  string: 'text',
  integer: 'integer',
  number: 'double precision',
  boolean: 'boolean',
  date: 'timestamptz',
};

/** A word of a class name in snake_case: `OrderLine` → `order_line`. */
const snakeOf = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();

/** Builds TypeORM's `EntitySchema`s from DTO classes with `@Field` and the TypeORM decorators. */
export interface TypeormSchemaBuilder {
  /**
   * The options of the entity schema of a class, before `EntitySchema` is made of them: a column
   * per `@Field` (PostgreSQL types; embedded classes, maps and objects as `jsonb`), the limits of
   * the validators, the primary key, the indexes and the relations.
   * @throws {DeveloperError} `leyyo.orm.no-fields`, `leyyo.orm.typeorm.not-an-entity`,
   * `leyyo.orm.typeorm.no-primary-key`.
   */
  options(cls: AnyClass): EntitySchemaOptions<Record<string, unknown>>;
  /** The entity schema of a class, made of `options(cls)`; the same class gives the same object. */
  of(cls: AnyClass): EntitySchema;
  /** The name of the entity of a class: `@TypeormEntity`'s `name`, else the class name. */
  nameOf(cls: AnyClass): string;
  /**
   * The field of the primary key of an entity class.
   * @throws {DeveloperError} `leyyo.orm.typeorm.no-primary-key`.
   */
  primaryOf(cls: AnyClass): string;
}

class TypeormSchemaBuilderImpl implements TypeormSchemaBuilder {
  private readonly _schemas = new Map<AnyClass, EntitySchema>();

  of(cls: AnyClass): EntitySchema {
    let schema = this._schemas.get(cls);
    if (schema === undefined) {
      schema = new EntitySchema(this.options(cls));
      this._schemas.set(cls, schema);
    }
    return schema;
  }

  nameOf(cls: AnyClass): string {
    return typeormMeta.entity(cls)?.name ?? cls.name;
  }

  primaryOf(cls: AnyClass): string {
    const field = ormModel
      .fields(cls)
      .find((f) => typeormMeta.primaryKey(cls, f.name) !== undefined);
    if (field === undefined) {
      throw new DeveloperError(
        'leyyo.orm.typeorm.no-primary-key',
        `${cls.name} needs a field with @PrimaryKey`,
        { owner: cls.name },
      );
    }
    return field.name;
  }

  options(cls: AnyClass): EntitySchemaOptions<Record<string, unknown>> {
    const meta = typeormMeta.entity(cls);
    if (meta === undefined) {
      throw new DeveloperError(
        'leyyo.orm.typeorm.not-an-entity',
        `${cls.name} needs @TypeormEntity to be a TypeORM entity`,
        { owner: cls.name },
      );
    }
    const columns: Record<string, EntitySchemaColumnOptions> = {};
    const relations: Record<string, EntitySchemaRelationOptions> = {};
    const indices: EntitySchemaIndexOptions[] = [];
    for (const field of ormModel.fields(cls)) {
      const relation = typeormMeta.relation(cls, field.name);
      if (relation !== undefined) {
        relations[field.name] = this._relation(relation, field);
        continue;
      }
      columns[field.name] = this._column(cls, field);
      for (const index of typeormMeta.indexes(cls, field.name)) {
        indices.push({
          columns: [field.name],
          ...(index.isUnique === true ? { unique: true } : {}),
          ...(index.name === undefined ? {} : { name: index.name }),
        });
      }
    }
    if (!Object.values(columns).some((c) => c.primary === true)) {
      throw new DeveloperError(
        'leyyo.orm.typeorm.no-primary-key',
        `${cls.name} needs a field with @PrimaryKey`,
        { owner: cls.name },
      );
    }
    for (const index of typeormMeta.indexes(cls)) {
      if (index.fields !== undefined) {
        indices.push({
          columns: [...index.fields],
          ...(index.isUnique === true ? { unique: true } : {}),
          ...(index.name === undefined ? {} : { name: index.name }),
        });
      }
    }
    return {
      name: this.nameOf(cls),
      target: cls,
      tableName: meta.table ?? snakeOf(cls.name),
      ...(meta.schema === undefined ? {} : { schema: meta.schema }),
      columns,
      relations,
      indices,
    };
  }

  private _column(cls: AnyClass, field: OrmFieldModel): EntitySchemaColumnOptions {
    const primary = typeormMeta.primaryKey(cls, field.name);
    return {
      ...this._type(field),
      ...(field.isRequired ? {} : { nullable: true }),
      ...(primary === undefined
        ? {}
        : {
            primary: true,
            ...(primary.generated === undefined ? {} : { generated: primary.generated }),
          }),
      ...typeormMeta.column(cls, field.name),
    } as EntitySchemaColumnOptions;
  }

  /** The column type of a value on PostgreSQL. */
  private _type(value: OrmValueModel): Partial<EntitySchemaColumnOptions> {
    const values = value.values?.filter((v) => v !== null);
    switch (value.kind) {
      case 'string':
        if (values !== undefined) {
          return { type: 'varchar', enum: [...values] };
        }
        return value.maxLength === undefined
          ? { type: 'text' }
          : { type: 'varchar', length: value.maxLength };
      case 'integer':
        return { type: 'integer' };
      case 'number':
        return { type: 'double precision' };
      case 'bigint':
        return { type: 'bigint', transformer: BIGINT };
      case 'boolean':
        return { type: 'boolean' };
      case 'date':
        return { type: 'timestamptz' };
      case 'array': {
        const item = value.item === undefined ? undefined : ARRAY_TYPES[value.item.kind];
        return item === undefined ? { type: 'jsonb' } : { type: item, array: true };
      }
      case 'map':
      case 'embedded':
      case 'object':
      case 'unknown':
        return { type: 'jsonb' };
    }
  }

  private _relation(relation: TypeormRelation, field: OrmFieldModel): EntitySchemaRelationOptions {
    const target = relation.target();
    const isOwner = relation.kind === 'many-to-one' || relation.kind === 'one-to-one';
    return {
      type: relation.kind,
      target: this.nameOf(target),
      ...(relation.inverse === undefined ? {} : { inverseSide: relation.inverse }),
      ...(relation.isEager === true ? { eager: true } : {}),
      ...(relation.isCascade === true ? { cascade: true } : {}),
      ...(relation.onDelete === undefined ? {} : { onDelete: relation.onDelete }),
      ...(isOwner ? { joinColumn: true, nullable: !field.isRequired } : {}),
      // The side of a many-to-many that owns the join table: the one marked, else the one without
      // `inverse`.
      ...(relation.kind === 'many-to-many' && (relation.isOwner ?? relation.inverse === undefined)
        ? { joinTable: true }
        : {}),
    };
  }
}

/** Builds the entity schemas of DTO classes: `typeormSchemas.of(User)`. */
export const typeormSchemas: TypeormSchemaBuilder = new TypeormSchemaBuilderImpl();
