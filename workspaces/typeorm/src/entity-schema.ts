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
  from: (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' ? BigInt(value) : value,
};

/** A boolean kept in a number column (Oracle): 1 or 0. */
const NUMBER_BOOLEAN: ValueTransformer = {
  to: (value: unknown) => (typeof value === 'boolean' ? (value ? 1 : 0) : value),
  from: (value: unknown) => (typeof value === 'number' ? value === 1 : value),
};

/** The databases whose column types the builder writes. */
export type TypeormDialect = 'postgres' | 'mysql' | 'mssql' | 'oracle' | 'sqlite';

/** The column of each kind of value on a database. */
interface DialectColumns {
  readonly text: Partial<EntitySchemaColumnOptions>;
  readonly varchar: (length: number) => Partial<EntitySchemaColumnOptions>;
  readonly enum: (values: readonly unknown[]) => Partial<EntitySchemaColumnOptions>;
  readonly integer: Partial<EntitySchemaColumnOptions>;
  readonly number: Partial<EntitySchemaColumnOptions>;
  readonly bigint: Partial<EntitySchemaColumnOptions>;
  readonly boolean: Partial<EntitySchemaColumnOptions>;
  readonly date: Partial<EntitySchemaColumnOptions>;
  readonly json: Partial<EntitySchemaColumnOptions>;
}

const DIALECTS: Readonly<Record<TypeormDialect, DialectColumns>> = {
  postgres: {
    text: { type: 'text' },
    varchar: (length) => ({ type: 'varchar', length }),
    enum: (values) => ({ type: 'varchar', enum: [...values] }),
    integer: { type: 'integer' },
    number: { type: 'double precision' },
    bigint: { type: 'bigint', transformer: BIGINT },
    boolean: { type: 'boolean' },
    date: { type: 'timestamptz' },
    json: { type: 'jsonb' },
  },
  mysql: {
    text: { type: 'text' },
    varchar: (length) => ({ type: 'varchar', length }),
    enum: (values) => ({ type: 'enum', enum: [...values] }),
    integer: { type: 'int' },
    number: { type: 'double' },
    bigint: { type: 'bigint', transformer: BIGINT },
    boolean: { type: 'boolean' },
    date: { type: 'datetime', precision: 3 },
    json: { type: 'json' },
  },
  mssql: {
    text: { type: 'nvarchar', length: 'MAX' },
    varchar: (length) => ({ type: 'nvarchar', length }),
    enum: (values) => ({ type: 'simple-enum', enum: [...values] }),
    integer: { type: 'int' },
    number: { type: 'float' },
    bigint: { type: 'bigint', transformer: BIGINT },
    boolean: { type: 'bit' },
    date: { type: 'datetime2' },
    json: { type: 'simple-json' },
  },
  oracle: {
    // A CLOB cannot be compared or indexed; an unbounded text is a long NVARCHAR2.
    text: { type: 'nvarchar2', length: 2000 },
    varchar: (length) => ({ type: 'nvarchar2', length }),
    // TypeORM has no enum on Oracle: a text as long as the longest value.
    enum: (values) => ({
      type: 'nvarchar2',
      length: Math.max(1, ...values.map((v) => String(v).length)),
    }),
    integer: { type: 'number', precision: 10, scale: 0 },
    number: { type: 'double precision' },
    bigint: { type: 'number', precision: 19, scale: 0, transformer: BIGINT },
    boolean: { type: 'number', precision: 1, scale: 0, transformer: NUMBER_BOOLEAN },
    date: { type: 'timestamp with time zone' },
    json: { type: 'simple-json' },
  },
  sqlite: {
    text: { type: 'text' },
    varchar: (length) => ({ type: 'varchar', length }),
    enum: (values) => ({ type: 'simple-enum', enum: [...values] }),
    integer: { type: 'integer' },
    number: { type: 'real' },
    bigint: { type: 'bigint', transformer: BIGINT },
    boolean: { type: 'boolean' },
    date: { type: 'datetime' },
    json: { type: 'simple-json' },
  },
};

/** Scalar kinds a PostgreSQL array column can hold, with their column type (other databases: JSON). */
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
   * per `@Field` in the types of the database (`postgres` by default: embedded classes, maps and
   * objects as `jsonb`, arrays of scalars as arrays; elsewhere JSON columns), the limits of the
   * validators, the primary key, the indexes and the relations.
   * @throws {DeveloperError} `leyyo.orm.no-fields`, `leyyo.orm.typeorm.not-an-entity`,
   * `leyyo.orm.typeorm.no-primary-key`.
   */
  options(cls: AnyClass, dialect?: TypeormDialect): EntitySchemaOptions<Record<string, unknown>>;
  /**
   * The entity schema of a class on a database (`postgres` by default), made of `options`; the same
   * class and database give the same object.
   */
  of(cls: AnyClass, dialect?: TypeormDialect): EntitySchema;
  /** The name of the entity of a class: `@TypeormEntity`'s `name`, else the class name. */
  nameOf(cls: AnyClass): string;
  /**
   * The field of the primary key of an entity class.
   * @throws {DeveloperError} `leyyo.orm.typeorm.no-primary-key`.
   */
  primaryOf(cls: AnyClass): string;
}

class TypeormSchemaBuilderImpl implements TypeormSchemaBuilder {
  private readonly _schemas = new Map<string, EntitySchema>();
  private readonly _ids = new Map<AnyClass, number>();

  of(cls: AnyClass, dialect: TypeormDialect = 'postgres'): EntitySchema {
    let id = this._ids.get(cls);
    if (id === undefined) {
      id = this._ids.size;
      this._ids.set(cls, id);
    }
    const key = `${dialect}:${String(id)}`;
    let schema = this._schemas.get(key);
    if (schema === undefined) {
      schema = new EntitySchema(this.options(cls, dialect));
      this._schemas.set(key, schema);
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
        {
          owner: cls.name,
          hint: 'Every entity needs a primary key, so its rows can be found, updated and related by id.',
          fix: "Mark the id field: @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number; (or generated: 'uuid', or none).",
        },
      );
    }
    return field.name;
  }

  options(
    cls: AnyClass,
    dialect: TypeormDialect = 'postgres',
  ): EntitySchemaOptions<Record<string, unknown>> {
    const meta = typeormMeta.entity(cls);
    if (meta === undefined) {
      throw new DeveloperError(
        'leyyo.orm.typeorm.not-an-entity',
        `${cls.name} needs @TypeormEntity to be a TypeORM entity`,
        {
          owner: cls.name,
          hint: 'A TypeORM entity is built from a class marked with @TypeormEntity, which carries its table and name.',
          fix: `Mark the class: @TypeormEntity('${snakeOf(cls.name)}') class ${cls.name} { ... }, or remove it from .entities(...).`,
        },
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
      columns[field.name] = this._column(cls, field, dialect);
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
        {
          owner: cls.name,
          hint: 'Every entity needs a primary key, so its rows can be found, updated and related by id.',
          fix: "Mark the id field: @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number; (or generated: 'uuid', or none).",
        },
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

  private _column(
    cls: AnyClass,
    field: OrmFieldModel,
    dialect: TypeormDialect,
  ): EntitySchemaColumnOptions {
    const primary = typeormMeta.primaryKey(cls, field.name);
    return {
      ...this._type(field, dialect),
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

  /** The column type of a value on a database. */
  private _type(value: OrmValueModel, dialect: TypeormDialect): Partial<EntitySchemaColumnOptions> {
    const columns = DIALECTS[dialect];
    const values = value.values?.filter((v) => v !== null);
    switch (value.kind) {
      case 'string':
        if (values !== undefined) {
          return columns.enum(values);
        }
        return value.maxLength === undefined ? columns.text : columns.varchar(value.maxLength);
      case 'integer':
        return columns.integer;
      case 'number':
        return columns.number;
      case 'bigint':
        return columns.bigint;
      case 'boolean':
        return columns.boolean;
      case 'date':
        return columns.date;
      case 'array': {
        const item = value.item === undefined ? undefined : ARRAY_TYPES[value.item.kind];
        return dialect === 'postgres' && item !== undefined
          ? { type: item, array: true }
          : columns.json;
      }
      case 'map':
      case 'embedded':
      case 'object':
      case 'unknown':
        return columns.json;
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
