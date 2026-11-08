<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░█████████████
░██    ░██░███    ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
░██    ░██░██     ░██   ░██   ░██
 ░███████ ░██     ░██   ░██   ░██

░█████████████  ░███████ ░████████  ░████████ ░███████  ░███████  ░███████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██░██    ░██░██    ░██░██       ░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██░██    ░██░██    ░██ ░███████ ░█████████
░██   ░██   ░██░██    ░██░██    ░██░██   ░███░██    ░██░██    ░██       ░██░██
░██   ░██   ░██ ░███████ ░██    ░██ ░█████░██ ░███████  ░███████  ░███████  ░███████
                                          ░██
                                    ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/orm-mongoose

Mongoose on a MongoDB store of `@leyyo/document-mongodb`, with schemas built from the `@Field`s of
a DTO class: one class is the DTO and the model. The store is opened with the driver's config and
checks; when the application has attached a store with the same parameters, Mongoose shares its
client instead of opening one (`dsr.5.5`, through Mongoose's `setClient`).

## Setup

```bash
npm install @leyyo/core @leyyo/orm @leyyo/orm-mongoose @leyyo/document @leyyo/document-mongodb
```

Mongoose comes with this package; import it from here (`import { mongoose } from
'@leyyo/orm-mongoose'`), never from `mongoose`.

```ts
import { Field } from '@leyyo/core';
import { Index, MongooseModel, OrmMongoose, Ref } from '@leyyo/orm-mongoose';
import { Max, MaxLength, Min } from '@leyyo/rule-validator';

@MongooseModel('notes', { schema: { timestamps: true } })
@Index({ fields: { status: 1, score: -1 } })
export class Note {
  @Field('text') id!: string; // Mongoose's id, the text of _id; not a path
  @Field('text') @MaxLength(100) @Index() title!: string;
  @Field('integer') @Min(0) @Max(10) score!: number;
  @Field("'draft' | 'sent'") status!: 'draft' | 'sent';
  @Field('text') @Ref(() => User) author!: string;

  get label(): string {
    return `#${this.title}`; // a virtual
  }
}

// The store's settings come from DOCUMENT_MONGODB_* (a name adds itself: DOCUMENT_MONGODB_REPORTS_*).
OrmMongoose.create().configure().models(Note, User).attach();
```

| Method                 | Required | What it takes                                                        |
| ---------------------- | -------- | -------------------------------------------------------------------- |
| `.configure(options?)` | yes      | the options of the MongoDB store (`url`, `database`, ...), or none   |
| `.models(...)`         | yes      | classes with `@MongooseModel`, or `{ name, schema }` written by hand |
| `.schema(hook)`        | no       | `(schema, model) => void` before a model is compiled: hooks, plugins |

## From `@Field` to the schema

| `@Field` and validators                   | Schema path                                         |
| ----------------------------------------- | --------------------------------------------------- |
| `text`, `string`                          | `String`; `@MinLength`, `@MaxLength`, `@Matches`    |
| `number`, `integer`                       | `Number`; `@Min`, `@Max`; `integer` checks integers |
| `bigint`, `boolean`, `date`               | `BigInt`, `Boolean`, `Date`                         |
| a union of literals (`'draft' \| 'sent'`) | `enum`                                              |
| `List<T>`, `T[]`, `Set<T>`                | an array of `T`                                     |
| `Record<K, V>`, `Map<K, V>`               | `Map` of `V`                                        |
| a DTO class                               | a subdocument without an `_id` of its own           |
| `object`, `unknown`                       | `Mixed`                                             |

A field without `undefined` or `null` in its type is `required`. A field named `id` is Mongoose's
`id` and no path.

| Decorator                                       | What it adds                                                    |
| ----------------------------------------------- | --------------------------------------------------------------- |
| `@MongooseModel(collection?, { name, schema })` | the model: its collection, name and Mongoose's schema options   |
| `@Index({ isUnique, isSparse, expiresMs })`     | an index of a field; on the class with `fields`, a compound one |
| `@Ref(() => Target)`                            | an `ObjectId` of the target's model, for `populate`             |
| `@Prop({ ... })`                                | Mongoose's own options of the path; they win                    |

The getters, methods and static methods of the class become virtuals, methods and statics
(`loadClass`).

## Use

```ts
import { Injectable } from '@leyyo/core';
import { InjectMongoose, type OrmMongoose } from '@leyyo/orm-mongoose';

@Injectable()
export class NoteService {
  @InjectMongoose() accessor db!: OrmMongoose;

  find(id: string) {
    return this.db.model(Note).findById(id).populate('author');
  }
}
```

`model(Class | name)` is the compiled model; `native` the Mongoose connection; `store` the MongoDB
store, `isOwned` whether the instance opened it.

## Lifecycle and health

`OrmMongooseHost` joins the application on import: at bootstrap it opens or shares every
instance's store, at shutdown it closes the stores the instances own; a shared store closes with
its own lifecycle. With `@leyyo/app-infra` imported, an instance that owns its store gets a
non-critical health check, `orm-mongoose-<name>`; a shared one has the check of its driver.
Metrics are not measured yet (`docs/todo.md`).

## Errors

| Key                                 | When                                                    |
| ----------------------------------- | ------------------------------------------------------- |
| `leyyo.orm.mongoose.not-a-model`    | a class of `.models(...)` without `@MongooseModel`      |
| `leyyo.orm.mongoose.no-models`      | `.models()` without a model                             |
| `leyyo.orm.mongoose.unknown-model`  | `model(...)` of a model the instance does not have      |
| `leyyo.orm.mongoose.missing-driver` | `@leyyo/document-mongodb` is not installed              |
| `leyyo.orm.ambiguous-share`         | several attached stores have the instance's parameters  |
| `leyyo.orm.no-fields`               | a model class without `@Field`                          |
| `leyyo.orm.not-resolved`            | `native`, `store` or `model(...)` read before bootstrap |
