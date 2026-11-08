import { builtin, registry } from '@leyyo/core';
import { typeorms, type OrmTypeorm } from './typeorm.ts';

/** What `@InjectTypeorm` was given. */
interface InjectTypeormOptions {
  readonly name?: string;
}

const injectTypeormDef = builtin('leyyo.orm.InjectTypeorm', () =>
  registry.define<InjectTypeormOptions>({
    fqn: 'leyyo.orm.InjectTypeorm',
    targets: ['accessor'],
    category: 'di',
    tags: ['orm', 'typeorm'],
    replace: ({ name }) => ({
      get: (): OrmTypeorm => typeorms.get(name),
    }),
  }),
);

/** The accessor decorator of `@InjectTypeorm`, of an `OrmTypeorm`. */
type TypeormAccessorDecorator = <This, V extends OrmTypeorm>(
  target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
) => ClassAccessorDecoratorResult<This, V>;

/**
 * Injects a TypeORM instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectTypeorm('reports') accessor db!: OrmTypeorm`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectTypeorm = injectTypeormDef.factory((name?: string): TypeormAccessorDecorator => {
  const options: InjectTypeormOptions = name === undefined ? {} : { name };
  return injectTypeormDef.decorate(options) as unknown as TypeormAccessorDecorator;
});
