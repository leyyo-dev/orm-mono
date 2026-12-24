import { builtin, registry, type DecoratorDef, type DecoratorFactory } from '@leyyo/core';
import type { OrmItem, OrmPool } from './pool.ts';

/** What `@Inject{Adapter}` was given. */
export interface OrmInjectOptions {
  readonly name?: string;
}

/** The accessor decorator of `@Inject{Adapter}`, of an instance of the adapter. */
export type OrmAccessorDecorator<T> = <This, V extends T>(
  target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
) => ClassAccessorDecoratorResult<This, V>;

/** The factory of `@Inject{Adapter}`: `@InjectTypeorm('reports') accessor db!: OrmTypeorm`. */
export type OrmInjectFactory<T> = ((name?: string) => OrmAccessorDecorator<T>) &
  DecoratorFactory<DecoratorDef<OrmInjectOptions, 'accessor'>>;

/**
 * Makes the injection decorator of an adapter's pool; each adapter calls it once, at import.
 * @internal
 */
export interface OrmInjectTool {
  /**
   * `@Inject{prefix}` (`leyyo.orm.Inject{prefix}`), which injects the instance of the pool, read on
   * every access: without a name it is `main`; a missing instance throws on access.
   */
  create<T extends OrmItem>(prefix: string, pool: OrmPool<T>): OrmInjectFactory<T>;
}

class OrmInjectToolImpl implements OrmInjectTool {
  create<T extends OrmItem>(prefix: string, pool: OrmPool<T>): OrmInjectFactory<T> {
    const fqn = `leyyo.orm.Inject${prefix}`;
    const def = builtin(fqn, () =>
      registry.define<OrmInjectOptions, 'accessor'>({
        fqn,
        targets: ['accessor'],
        category: 'di',
        tags: ['orm', pool.kind],
        replace: ({ name }) => ({
          get: (): T => pool.get(name),
        }),
      }),
    );
    return def.factory((name?: string): OrmAccessorDecorator<T> => {
      const options: OrmInjectOptions = name === undefined ? {} : { name };
      return def.decorate(options) as unknown as OrmAccessorDecorator<T>;
    });
  }
}

/**
 * Makes the injection decorators of the adapters; only the adapters of leyyo/orm-mono call it.
 * @internal
 */
export const ormInject: OrmInjectTool = new OrmInjectToolImpl();
