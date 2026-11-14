import { ormInject } from '@leyyo/orm';
import { drizzles } from './drizzle.ts';

/**
 * Injects a Drizzle instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectDrizzle('reports') accessor db!: OrmDrizzle`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectDrizzle = ormInject.create('Drizzle', drizzles);
