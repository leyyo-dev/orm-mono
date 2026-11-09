import { DeveloperError, type AnyClass } from '@leyyo/core';
import { ormModel, type OrmFieldModel, type OrmValueModel } from '@leyyo/orm';
import {
  Schema,
  type IndexOptions,
  type SchemaDefinition,
  type SchemaDefinitionProperty,
} from 'mongoose';
import { mongooseMeta, type MongooseIndexOptions } from './decorators.ts';

/** A field named `id` is Mongoose's `id`, the text of `_id`; it is no path of the schema. */
const ID = 'id';

/** Builds Mongoose schemas from DTO classes with `@Field` and the Mongoose decorators. */
export interface MongooseSchemaBuilder {
  /**
   * The schema of a model class: a path per `@Field` (embedded DTO classes as subdocument
   * schemas), the limits of the validators, the indexes (`@Index` of the fields and the class,
   * also inside embedded classes, under their path), and the getters, methods and static
   * methods of the class (`loadClass`). The same class gives the same schema object.
   * @throws {DeveloperError} `leyyo.orm.no-fields`, `leyyo.orm.mongoose.not-a-model` for a class
   * without `@MongooseModel`.
   */
  of(cls: AnyClass): Schema;
  /** The name of the model of a class: `@MongooseModel`'s `name`, else the class name. */
  nameOf(cls: AnyClass): string;
}

class MongooseSchemaBuilderImpl implements MongooseSchemaBuilder {
  private readonly _schemas = new Map<AnyClass, Schema>();
  private readonly _embedded = new Map<AnyClass, Schema>();

  of(cls: AnyClass): Schema {
    const known = this._schemas.get(cls);
    if (known !== undefined) {
      return known;
    }
    const meta = mongooseMeta.model(cls);
    if (meta === undefined) {
      throw new DeveloperError(
        'leyyo.orm.mongoose.not-a-model',
        `${cls.name} needs @MongooseModel to be a Mongoose model`,
        {
          owner: cls.name,
          hint: 'A Mongoose model is built from a class marked with @MongooseModel, which carries its collection and name.',
          fix: `Mark the class: @MongooseModel() class ${cls.name} { ... }, or remove it from .models(...).`,
        },
      );
    }
    const schema = new Schema(this._definition(cls), {
      ...meta.schema,
      ...(meta.collection === undefined ? {} : { collection: meta.collection }),
    });
    this._addIndexes(schema, cls);
    schema.loadClass(cls);
    this._schemas.set(cls, schema);
    return schema;
  }

  nameOf(cls: AnyClass): string {
    return mongooseMeta.model(cls)?.name ?? cls.name;
  }

  private _definition(cls: AnyClass): SchemaDefinition {
    const definition: SchemaDefinition = {};
    for (const field of ormModel.fields(cls)) {
      if (field.name !== ID) {
        // The path is built from the field's model; Mongoose's own type of it is too narrow.
        definition[field.name] = this._path(cls, field) as SchemaDefinitionProperty;
      }
    }
    return definition;
  }

  private _path(cls: AnyClass, field: OrmFieldModel): Record<string, unknown> {
    const ref = mongooseMeta.ref(cls, field.name);
    const type = ref === undefined ? this._type(field) : { type: Schema.Types.ObjectId };
    // `@Prop` comes last, so Mongoose's own options win; its type is a class of Mongoose.
    return Object.assign(
      {
        ...type,
        ...(ref === undefined ? {} : { ref: this.nameOf(ref) }),
        ...(field.isRequired ? { required: true } : {}),
      },
      mongooseMeta.prop(cls, field.name),
    );
  }

  /** The type of a value and the options its kind takes from the limits. */
  private _type(value: OrmValueModel): Record<string, unknown> {
    const enumOf =
      value.values === undefined ? {} : { enum: value.values.filter((v) => v !== null) };
    switch (value.kind) {
      case 'string':
        return {
          type: String,
          ...enumOf,
          ...(value.minLength === undefined ? {} : { minlength: value.minLength }),
          ...(value.maxLength === undefined ? {} : { maxlength: value.maxLength }),
          ...(value.pattern === undefined ? {} : { match: new RegExp(value.pattern) }),
        };
      case 'number':
      case 'integer':
        return {
          type: Number,
          ...enumOf,
          ...(value.minimum === undefined ? {} : { min: value.minimum }),
          ...(value.maximum === undefined ? {} : { max: value.maximum }),
          ...(value.kind === 'integer'
            ? { validate: { validator: Number.isInteger, message: '{PATH} is not an integer' } }
            : {}),
        };
      case 'bigint':
        return { type: BigInt };
      case 'boolean':
        return { type: Boolean };
      case 'date':
        return { type: Date };
      case 'array':
        return { type: [value.item === undefined ? Schema.Types.Mixed : this._item(value.item)] };
      case 'map':
        return {
          type: Map,
          of: value.item === undefined ? Schema.Types.Mixed : this._item(value.item),
        };
      case 'embedded':
        return { type: value.target === undefined ? Schema.Types.Mixed : this._sub(value.target) };
      case 'object':
      case 'unknown':
        return { type: Schema.Types.Mixed };
    }
  }

  /** The type of an item of an array or a value of a map. */
  private _item(value: OrmValueModel): unknown {
    if (value.kind === 'embedded' && value.target !== undefined) {
      return this._sub(value.target);
    }
    return this._type(value);
  }

  /** The schema of an embedded DTO class: a subdocument without an `_id` of its own. */
  private _sub(cls: AnyClass): Schema {
    let schema = this._embedded.get(cls);
    if (schema === undefined) {
      schema = new Schema(this._definition(cls), { _id: false });
      // Mongoose carries them up to the model, under the path of the subdocument.
      this._addIndexes(schema, cls);
      this._embedded.set(cls, schema);
    }
    return schema;
  }

  /** The indexes of a class: compound ones of the class, then those of its fields. */
  private _addIndexes(schema: Schema, cls: AnyClass): void {
    for (const index of mongooseMeta.indexes(cls)) {
      if (index.fields !== undefined) {
        schema.index({ ...index.fields }, this._indexOptions(index));
      }
    }
    for (const field of ormModel.fields(cls)) {
      for (const index of mongooseMeta.indexes(cls, field.name)) {
        schema.index({ [field.name]: 1 }, this._indexOptions(index));
      }
    }
  }

  private _indexOptions(index: MongooseIndexOptions): IndexOptions {
    return {
      ...(index.isUnique === true ? { unique: true } : {}),
      ...(index.isSparse === true ? { sparse: true } : {}),
      ...(index.expiresMs === undefined ? {} : { expireAfterSeconds: index.expiresMs / 1000 }),
    };
  }
}

/** Builds the Mongoose schemas of DTO classes: `mongooseSchemas.of(User)`. */
export const mongooseSchemas: MongooseSchemaBuilder = new MongooseSchemaBuilderImpl();
