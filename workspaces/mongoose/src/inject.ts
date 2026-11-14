import { ormInject } from '@leyyo/orm';
import { mongooses } from './mongoose.ts';

/**
 * Injects a Mongoose instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectMongoose('reports') accessor db!: OrmMongoose`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectMongoose = ormInject.create('Mongoose', mongooses);
