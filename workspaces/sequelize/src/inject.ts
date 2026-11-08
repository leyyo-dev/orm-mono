import { builtin, registry } from '@leyyo/core';
import { sequelizes, type OrmSequelize } from './sequelize.ts';

/** What `@InjectSequelize` was given. */
interface InjectSequelizeOptions {
  readonly name?: string;
}

const injectSequelizeDef = builtin('leyyo.orm.InjectSequelize', () =>
  registry.define<InjectSequelizeOptions>({
    fqn: 'leyyo.orm.InjectSequelize',
    targets: ['accessor'],
    category: 'di',
    tags: ['orm', 'sequelize'],
    replace: ({ name }) => ({
      get: (): OrmSequelize => sequelizes.get(name),
    }),
  }),
);

/** The accessor decorator of `@InjectSequelize`, of an `OrmSequelize`. */
type SequelizeAccessorDecorator = <This, V extends OrmSequelize>(
  target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
) => ClassAccessorDecoratorResult<This, V>;

/**
 * Injects a Sequelize instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectSequelize('reports') accessor db!: OrmSequelize`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectSequelize = injectSequelizeDef.factory(
  (name?: string): SequelizeAccessorDecorator => {
    const options: InjectSequelizeOptions = name === undefined ? {} : { name };
    return injectSequelizeDef.decorate(options) as unknown as SequelizeAccessorDecorator;
  },
);
