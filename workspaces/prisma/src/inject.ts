import { builtin, registry } from '@leyyo/core';
import { prismas, type OrmPrisma } from './prisma.ts';

/** What `@InjectPrisma` was given. */
interface InjectPrismaOptions {
  readonly name?: string;
}

const injectPrismaDef = builtin('leyyo.orm.InjectPrisma', () =>
  registry.define<InjectPrismaOptions>({
    fqn: 'leyyo.orm.InjectPrisma',
    targets: ['accessor'],
    category: 'di',
    tags: ['orm', 'prisma'],
    replace: ({ name }) => ({
      get: (): OrmPrisma => prismas.get(name),
    }),
  }),
);

/** The accessor decorator of `@InjectPrisma`, typed by the accessor's client. */
type PrismaAccessorDecorator = <This, V extends OrmPrisma>(
  target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
) => ClassAccessorDecoratorResult<This, V>;

/**
 * Injects a Prisma instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectPrisma('reports') accessor db!: OrmPrisma<PrismaClient>`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectPrisma = injectPrismaDef.factory((name?: string): PrismaAccessorDecorator => {
  const options: InjectPrismaOptions = name === undefined ? {} : { name };
  return injectPrismaDef.decorate(options) as unknown as PrismaAccessorDecorator;
});
