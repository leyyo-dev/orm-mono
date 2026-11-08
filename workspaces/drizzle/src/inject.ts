import { builtin, registry } from '@leyyo/core';
import { drizzles, type OrmDrizzle } from './drizzle.ts';

/** What `@InjectDrizzle` was given. */
interface InjectDrizzleOptions {
  readonly name?: string;
}

const injectDrizzleDef = builtin('leyyo.orm.InjectDrizzle', () =>
  registry.define<InjectDrizzleOptions>({
    fqn: 'leyyo.orm.InjectDrizzle',
    targets: ['accessor'],
    category: 'di',
    tags: ['orm', 'drizzle'],
    replace: ({ name }) => ({
      get: (): OrmDrizzle => drizzles.get(name),
    }),
  }),
);

/** The accessor decorator of `@InjectDrizzle`, of an `OrmDrizzle`. */
type DrizzleAccessorDecorator = <This, V extends OrmDrizzle>(
  target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
) => ClassAccessorDecoratorResult<This, V>;

/**
 * Injects a Drizzle instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectDrizzle('reports') accessor db!: OrmDrizzle`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectDrizzle = injectDrizzleDef.factory((name?: string): DrizzleAccessorDecorator => {
  const options: InjectDrizzleOptions = name === undefined ? {} : { name };
  return injectDrizzleDef.decorate(options) as unknown as DrizzleAccessorDecorator;
});
