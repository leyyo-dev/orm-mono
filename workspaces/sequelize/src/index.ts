import './guard.ts';
import './literals.ts';

export {
  Attribute,
  BelongsTo,
  BelongsToMany,
  HasMany,
  HasOne,
  Index,
  PrimaryKey,
  SequelizeModel,
  sequelizeMeta,
  type SequelizeAssociation,
  type SequelizeAssociationOptions,
  type SequelizeIndexOptions,
  type SequelizeMeta,
  type SequelizeModelOptions,
  type SequelizeOnDelete,
  type SequelizePrimaryKeyOptions,
} from './decorators.ts';
export { OrmSequelizeHost } from './host.ts';
export { InjectSequelize } from './inject.ts';
export { ormSequelizeMetrics, type OrmSequelizeMetrics } from './metrics.ts';
export { sequelizeModels, type SequelizeDefinition, type SequelizeModelBuilder } from './model.ts';
export {
  OrmSequelize,
  OrmSequelizeSetup,
  sequelizes,
  type OrmSequelizeDefineHook,
  type OrmSequelizeNative,
  type OrmSequelizeType,
  type OrmSequelizeTypes,
} from './sequelize.ts';
// The only Sequelize of the process; applications import it from here.
export * as sequelize from 'sequelize';
export {
  SequelizeAssociationKindItems,
  type SequelizeAssociationKind,
} from './sequelize-association-kind.ts';
