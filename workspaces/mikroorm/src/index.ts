import './guard.ts';
import './literals.ts';

export {
  Index,
  ManyToMany,
  ManyToOne,
  MikroormEntity,
  mikroormMeta,
  OneToMany,
  OneToOne,
  PrimaryKey,
  Property,
  type MikroormEntityOptions,
  type MikroormIndexOptions,
  type MikroormMeta,
  type MikroormOnDelete,
  type MikroormPrimaryKeyOptions,
  type MikroormRelation,
  type MikroormRelationOptions,
} from './decorators.ts';
export {
  mikroormSchemas,
  type MikroormSchemaBuilder,
  type MikroormSchemaMetadata,
} from './entity-schema.ts';
export { OrmMikroormHost } from './host.ts';
export { InjectMikroorm } from './inject.ts';
export { ormMikroormMetrics, type OrmMikroormMetrics } from './metrics.ts';
export {
  mikroorms,
  OrmMikroorm,
  OrmMikroormSetup,
  type OrmMikroormEntitySource,
  type OrmMikroormNative,
  type OrmMikroormSchemaHook,
  type OrmMikroormType,
  type OrmMikroormTypes,
} from './mikroorm.ts';
// The only MikroORM of the process; applications import it from here.
export * as mikroorm from '@mikro-orm/core';
export { MikroormRelationKindItems, type MikroormRelationKind } from './mikroorm-relation-kind.ts';
