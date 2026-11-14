import { ormInject } from '@leyyo/orm';
import { prismas } from './prisma.ts';

/**
 * Injects a Prisma instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectPrisma('reports') accessor db!: OrmPrisma<PrismaClient>`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectPrisma = ormInject.create('Prisma', prismas);
