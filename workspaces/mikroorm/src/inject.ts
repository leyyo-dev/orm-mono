import { builtin, registry } from '@leyyo/core';
import { mikroorms, type OrmMikroorm } from './mikroorm.ts';

/** What `@InjectMikroorm` was given. */
interface InjectMikroormOptions {
  readonly name?: string;
}

const injectMikroormDef = builtin('leyyo.orm.InjectMikroorm', () =>
  registry.define<InjectMikroormOptions>({
    fqn: 'leyyo.orm.InjectMikroorm',
    targets: ['accessor'],
    category: 'di',
    tags: ['orm', 'mikroorm'],
    replace: ({ name }) => ({
      get: (): OrmMikroorm => mikroorms.get(name),
    }),
  }),
);

/** The accessor decorator of `@InjectMikroorm`, of an `OrmMikroorm`. */
type MikroormAccessorDecorator = <This, V extends OrmMikroorm>(
  target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
) => ClassAccessorDecoratorResult<This, V>;

/**
 * Injects a MikroORM instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectMikroorm('reports') accessor db!: OrmMikroorm`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectMikroorm = injectMikroormDef.factory(
  (name?: string): MikroormAccessorDecorator => {
    const options: InjectMikroormOptions = name === undefined ? {} : { name };
    return injectMikroormDef.decorate(options) as unknown as MikroormAccessorDecorator;
  },
);
