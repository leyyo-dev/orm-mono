import { builtin, registry } from '@leyyo/core';
import { mongooses, type OrmMongoose } from './mongoose.ts';

/** What `@InjectMongoose` was given. */
interface InjectMongooseOptions {
  readonly name?: string;
}

const injectMongooseDef = builtin('leyyo.orm.InjectMongoose', () =>
  registry.define<InjectMongooseOptions>({
    fqn: 'leyyo.orm.InjectMongoose',
    targets: ['accessor'],
    category: 'di',
    tags: ['orm', 'mongoose'],
    replace: ({ name }) => ({
      get: (): OrmMongoose => mongooses.get(name),
    }),
  }),
);

/** The accessor decorator of `@InjectMongoose`, of an `OrmMongoose`. */
type MongooseAccessorDecorator = <This, V extends OrmMongoose>(
  target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
) => ClassAccessorDecoratorResult<This, V>;

/**
 * Injects a Mongoose instance of the pool, read on every access, so the order of setup and bootstrap
 * does not matter: `@InjectMongoose('reports') accessor db!: OrmMongoose`. Without a name
 * it is `main`; a missing instance throws on access.
 */
export const InjectMongoose = injectMongooseDef.factory(
  (name?: string): MongooseAccessorDecorator => {
    const options: InjectMongooseOptions = name === undefined ? {} : { name };
    return injectMongooseDef.decorate(options) as unknown as MongooseAccessorDecorator;
  },
);
