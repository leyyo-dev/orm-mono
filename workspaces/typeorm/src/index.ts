import './guard.ts';
import './literals.ts';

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
  type TypeormRelationOptions,
} from './decorators.ts';
export { typeormSchemas, type TypeormSchemaBuilder } from './entity-schema.ts';
export { OrmTypeormHost } from './host.ts';
export { InjectTypeorm } from './inject.ts';
export { ormTypeormMetrics, type OrmTypeormMetrics } from './metrics.ts';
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
export { TypeormRelationKindItems, type TypeormRelationKind } from './typeorm-relation-kind.ts';
export { TypeormDialectItems, type TypeormDialect } from './typeorm-dialect.ts';
