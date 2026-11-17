import { DeveloperError, type AnyClass } from '@leyyo/core';
import { ormModel, type OrmFieldModel, type OrmValueModel } from '@leyyo/orm';
import {
  DataTypes,
  type IndexesOptions,
  type ModelAttributeColumnOptions,
  type ModelAttributes,
  type ModelOptions,
  type ModelStatic,
  type Model,
  type Sequelize,
} from 'sequelize';
import { sequelizeMeta } from './decorators.ts';

/** What `define()` of Sequelize is given for a model, as the builder writes it. */
export interface SequelizeDefinition {
  readonly name: string;
  readonly attributes: ModelAttributes;
  readonly options: ModelOptions;
}

/** A class name in snake_case: `OrderLine` → `order_line`. */
const snakeOf = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();

/** Builds Sequelize models from DTO classes with `@Field` and the Sequelize decorators. */
export interface SequelizeModelBuilder {
  /**
   * What `define()` takes for a class: an attribute per `@Field` (arrays, maps, embedded classes
   * and objects as `JSON`), the limits of the validators as Sequelize's validations, the primary
   * key and the indexes; association fields are left to `associate`.
   * @throws {DeveloperError} `leyyo.orm.no-fields`, `leyyo.orm.sequelize.not-a-model`,
   * `leyyo.orm.sequelize.no-primary-key`.
   */
  definition(cls: AnyClass): SequelizeDefinition;
  /** The name of the model of a class: `@SequelizeModel`'s `name`, else the class name. */
  nameOf(cls: AnyClass): string;
  /**
   * The field of the primary key of a model class.
   * @throws {DeveloperError} `leyyo.orm.sequelize.no-primary-key`.
   */
  primaryOf(cls: AnyClass): string;
  /**
   * Makes the associations of a class between the models defined on a Sequelize instance; the
   * field name is the association's `as`.
   * @throws {DeveloperError} `leyyo.orm.sequelize.unknown-model` for a target not defined there.
   */
  associate(sequelize: Sequelize, cls: AnyClass): void;
}

class SequelizeModelBuilderImpl implements SequelizeModelBuilder {
  nameOf(cls: AnyClass): string {
    return sequelizeMeta.model(cls)?.name ?? cls.name;
  }

  primaryOf(cls: AnyClass): string {
    const field = ormModel
      .fields(cls)
      .find((f) => sequelizeMeta.primaryKey(cls, f.name) !== undefined);
    if (field === undefined) {
      throw new DeveloperError(
        'leyyo.orm.sequelize.no-primary-key',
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

  definition(cls: AnyClass): SequelizeDefinition {
    const meta = sequelizeMeta.model(cls);
    if (meta === undefined) {
      throw new DeveloperError(
        'leyyo.orm.sequelize.not-a-model',
        `${cls.name} needs @SequelizeModel to be a Sequelize model`,
        {
          owner: cls.name,
          hint: 'A Sequelize model is defined from a class marked with @SequelizeModel, which carries its table and name.',
          fix: `Mark the class: @SequelizeModel('${snakeOf(cls.name)}') class ${cls.name} { ... }, or remove it from .models(...).`,
        },
      );
    }
    this.primaryOf(cls);
    const attributes: Record<string, ModelAttributeColumnOptions> = {};
    const indexes: IndexesOptions[] = [];
    for (const field of ormModel.fields(cls)) {
      if (sequelizeMeta.association(cls, field.name) !== undefined) {
        continue;
      }
      attributes[field.name] = this._attribute(cls, field);
      for (const index of sequelizeMeta.indexes(cls, field.name)) {
        indexes.push({
          fields: [field.name],
          ...(index.isUnique === true ? { unique: true } : {}),
          ...(index.name === undefined ? {} : { name: index.name }),
        });
      }
    }
    for (const index of sequelizeMeta.indexes(cls)) {
      if (index.fields !== undefined) {
        indexes.push({
          fields: [...index.fields],
          ...(index.isUnique === true ? { unique: true } : {}),
          ...(index.name === undefined ? {} : { name: index.name }),
        });
      }
    }
    return {
      name: this.nameOf(cls),
      attributes,
      options: {
        timestamps: false,
        ...meta.model,
        tableName: meta.table ?? snakeOf(cls.name),
        ...(indexes.length === 0 ? {} : { indexes }),
      },
    };
  }

  associate(sequelize: Sequelize, cls: AnyClass): void {
    const source = this._model(sequelize, cls);
    for (const field of ormModel.fields(cls)) {
      const association = sequelizeMeta.association(cls, field.name);
      if (association === undefined) {
        continue;
      }
      const target = this._model(sequelize, association.target());
      const options = {
        as: field.name,
        ...(association.foreignKey === undefined ? {} : { foreignKey: association.foreignKey }),
        ...(association.onDelete === undefined ? {} : { onDelete: association.onDelete }),
      };
      switch (association.kind) {
        case 'belongs-to':
          source.belongsTo(target, options);
          break;
        case 'has-one':
          source.hasOne(target, options);
          break;
        case 'has-many':
          source.hasMany(target, options);
          break;
        case 'belongs-to-many':
          source.belongsToMany(target, { ...options, through: association.through ?? '' });
          break;
      }
    }
  }

  private _model(sequelize: Sequelize, cls: AnyClass): ModelStatic<Model> {
    const name = this.nameOf(cls);
    if (!sequelize.isDefined(name)) {
      throw new DeveloperError(
        'leyyo.orm.sequelize.unknown-model',
        `${name} is not a model of this Sequelize instance`,
        {
          model: name,
          hint: 'An association joins two models defined on the same instance; a target missing from .models(...) has no model there.',
          fix: `Add the class of ${name} to the setup's .models(...) next to the classes that refer to it.`,
        },
      );
    }
    return sequelize.model(name);
  }

  private _attribute(cls: AnyClass, field: OrmFieldModel): ModelAttributeColumnOptions {
    const primary = sequelizeMeta.primaryKey(cls, field.name);
    const validate = this._validate(field);
    return Object.assign(
      {
        ...this._type(field),
        allowNull: !field.isRequired,
        ...(validate === undefined ? {} : { validate }),
        ...(primary === undefined
          ? {}
          : {
              primaryKey: true,
              allowNull: false,
              ...(primary.generated === 'increment' ? { autoIncrement: true } : {}),
              ...(primary.generated === 'uuid'
                ? { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4 }
                : {}),
            }),
      },
      sequelizeMeta.attribute(cls, field.name),
    ) as ModelAttributeColumnOptions;
  }

  /** The data type of a value. */
  private _type(value: OrmValueModel): Pick<ModelAttributeColumnOptions, 'type'> {
    const values = value.values?.filter((v): v is string => typeof v === 'string');
    switch (value.kind) {
      case 'string':
        if (values !== undefined && values.length > 0) {
          return { type: DataTypes.ENUM(...values) };
        }
        return {
          type: value.maxLength === undefined ? DataTypes.TEXT : DataTypes.STRING(value.maxLength),
        };
      case 'integer':
        return { type: DataTypes.INTEGER };
      case 'number':
        return { type: DataTypes.DOUBLE };
      case 'bigint':
        return { type: DataTypes.BIGINT };
      case 'boolean':
        return { type: DataTypes.BOOLEAN };
      case 'date':
        return { type: DataTypes.DATE };
      case 'array':
      case 'map':
      case 'embedded':
      case 'object':
      case 'unknown':
        return { type: DataTypes.JSON };
    }
  }

  /** The limits of the validators as Sequelize's validations. */
  private _validate(value: OrmValueModel): ModelAttributeColumnOptions['validate'] {
    const validate: Record<string, unknown> = {};
    if (value.minLength !== undefined || value.maxLength !== undefined) {
      validate['len'] = [value.minLength ?? 0, value.maxLength ?? Number.MAX_SAFE_INTEGER];
    }
    if (value.minimum !== undefined) {
      validate['min'] = value.minimum;
    }
    if (value.maximum !== undefined) {
      validate['max'] = value.maximum;
    }
    if (value.pattern !== undefined) {
      validate['is'] = new RegExp(value.pattern);
    }
    if (value.kind === 'integer') {
      validate['isInt'] = true;
    }
    return Object.keys(validate).length === 0 ? undefined : validate;
  }
}

/** Builds the Sequelize models of DTO classes: `sequelizeModels.definition(User)`. */
export const sequelizeModels: SequelizeModelBuilder = new SequelizeModelBuilderImpl();
