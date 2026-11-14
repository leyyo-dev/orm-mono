import { ormInject } from '@leyyo/orm';
import { mikroorms } from './mikroorm.ts';

/**
 * Injects a MikroORM instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectMikroorm('reports') accessor db!: OrmMikroorm`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectMikroorm = ormInject.create('Mikroorm', mikroorms);
