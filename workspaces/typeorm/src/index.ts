import './guard.ts';

export {
  Column,
  Index,
  ManyToMany,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryKey,
  TypeormEntity,
  typeormMeta,
  type TypeormEntityOptions,
  type TypeormIndexOptions,
  type TypeormMeta,
  type TypeormOnDelete,
  type TypeormPrimaryKeyOptions,
  type TypeormRelation,
  type TypeormRelationKind,
  type TypeormRelationOptions,
} from './decorators.ts';
export { typeormSchemas, type TypeormDialect, type TypeormSchemaBuilder } from './entity-schema.ts';
export { OrmTypeormHost } from './host.ts';
export { InjectTypeorm } from './inject.ts';
export { ormTypeormMetrics, type OrmTypeormMetrics, type OrmTypeormResult } from './metrics.ts';
export {
  OrmTypeorm,
  OrmTypeormSetup,
  typeorms,
  type OrmTypeormEntitySource,
  type OrmTypeormNative,
  type OrmTypeormSchemaHook,
  type OrmTypeormType,
  type OrmTypeormTypes,
} from './typeorm.ts';
// The only TypeORM of the process; applications import it from here.
export * as typeorm from 'typeorm';
