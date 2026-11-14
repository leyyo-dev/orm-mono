import { ormInject } from '@leyyo/orm';
import { typeorms } from './typeorm.ts';

/**
 * Injects a TypeORM instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectTypeorm('reports') accessor db!: OrmTypeorm`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectTypeorm = ormInject.create('Typeorm', typeorms);
