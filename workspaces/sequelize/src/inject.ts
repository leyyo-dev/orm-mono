import { ormInject } from '@leyyo/orm';
import { sequelizes } from './sequelize.ts';

/**
 * Injects a Sequelize instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectSequelize('reports') accessor db!: OrmSequelize`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectSequelize = ormInject.create('Sequelize', sequelizes);
