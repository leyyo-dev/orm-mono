import './guard.ts';

export {
  Index,
  mongooseMeta,
  MongooseModel,
  Prop,
  Ref,
  type MongooseIndexOptions,
  type MongooseMeta,
  type MongooseModelOptions,
} from './decorators.ts';
export { OrmMongooseHost } from './host.ts';
export { InjectMongoose } from './inject.ts';
export { ormMongooseMetrics, type OrmMongooseMetrics, type OrmMongooseResult } from './metrics.ts';
export {
  mongooses,
  OrmMongoose,
  OrmMongooseSetup,
  type OrmMongooseModelSource,
  type OrmMongooseSchemaHook,
  type OrmMongooseSchemaModel,
} from './mongoose.ts';
export { mongooseSchemas, type MongooseSchemaBuilder } from './schema.ts';
// The only Mongoose of the process; applications import it from here.
export { default as mongoose } from 'mongoose';
