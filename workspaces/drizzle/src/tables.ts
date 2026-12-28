import { randomUUID } from 'node:crypto';
import { builtin, DeveloperError, registry, type AnyClass, type DecoratorDef } from '@leyyo/core';
import { ormModel, type OrmFieldModel } from '@leyyo/orm';
import type { Table } from 'drizzle-orm';
import * as my from 'drizzle-orm/mysql-core';
import * as pg from 'drizzle-orm/pg-core';
import * as lite from 'drizzle-orm/sqlite-core';
import type { OrmDrizzleType } from './drizzle.ts';
import { FQN } from './leyyo/namespace.ts';

/** What `@DrizzleTable` was given. */
export interface DrizzleTableOptions {
  /** The table; the class name in snake_case when missing. */
  readonly table?: string;
}

/** What `@PrimaryKey` was given. */
export interface DrizzlePrimaryKeyOptions {
  /** How the value is made; given by the application when missing. */
  readonly generated?: 'increment' | 'uuid';
}

/** What `@Index` was given, on a field or, with `fields`, on the class. */
export interface DrizzleIndexOptions {
  /** The fields of a compound index, only on a class. */
  readonly fields?: readonly string[];
  readonly isUnique?: boolean;
  /** The name of the index; `{table}_{fields}_idx` when missing. */
  readonly name?: string;
}

const CATEGORY = 'orm';

registry.defineCategory(CATEGORY);

const tableDef = builtin(FQN.of('DrizzleTable'), () =>
  registry.define<DrizzleTableOptions, 'class'>({
    fqn: FQN.of('DrizzleTable'),
    targets: ['class'],
    category: CATEGORY,
  }),
);

const primaryDef = builtin(FQN.of('DrizzlePrimaryKey'), () =>
  registry.define<DrizzlePrimaryKeyOptions, 'field'>({
    fqn: FQN.of('DrizzlePrimaryKey'),
    targets: ['field'],
    category: CATEGORY,
  }),
);

const indexDef = builtin(FQN.of('DrizzleIndex'), () =>
  registry.define<DrizzleIndexOptions, 'class' | 'field'>({
    fqn: FQN.of('DrizzleIndex'),
    targets: ['class', 'field'],
    repeat: 'multiple',
    category: CATEGORY,
  }),
);

/**
 * Makes a DTO class a Drizzle table, built from its `@Field`s by `drizzleTables.of(cls, type)`:
 * `@DrizzleTable('notes')`. A table written with Drizzle stays the typed way; this one is untyped.
 */
export const DrizzleTable = tableDef.factory((table?: string) =>
  tableDef.decorate(table === undefined ? {} : { table }),
);

/** The primary key: `@PrimaryKey({ generated: 'increment' })`. */
export const PrimaryKey = primaryDef.factory((options: DrizzlePrimaryKeyOptions = {}) =>
  primaryDef.decorate(options),
);

/** An index of a field, or a compound one on the class with `fields`; repeat it for several. */
export const Index = indexDef.factory((options: DrizzleIndexOptions = {}) =>
  indexDef.decorate(options),
);

/** The options of a decorator on a class (`member` left out) or one of its fields. */
function optionsOf<O>(cls: AnyClass, def: DecoratorDef<O>, member?: string): readonly O[] {
  return registry
    .decoratorsOf(cls, { def })
    .filter((e) => e.member === member)
    .map((e) => e.options as O);
}

/** A class name in snake_case: `OrderLine` → `order_line`. */
const snakeOf = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();

/** A column builder of any dialect, as far as the builder chains it. */
interface ColumnBuilder {
  notNull(): ColumnBuilder;
  primaryKey(options?: object): ColumnBuilder;
  $defaultFn(fn: () => unknown): ColumnBuilder;
}

/** What a dialect needs: its table function, its columns by kind and its index functions. */
interface DialectTables {
  readonly table: (
    name: string,
    columns: Record<string, ColumnBuilder>,
    extra: (t: Record<string, unknown>) => unknown[],
  ) => Table;
  readonly column: (field: OrmFieldModel, name: string) => ColumnBuilder;
  readonly increment: (name: string) => ColumnBuilder;
  readonly uuid: (name: string) => ColumnBuilder;
  readonly index: (name: string, isUnique: boolean) => { on(...columns: unknown[]): unknown };
}

const as = (value: unknown): ColumnBuilder => value as ColumnBuilder;

const DIALECTS: Readonly<Record<OrmDrizzleType, DialectTables>> = {
  postgres: {
    table: (name, columns, extra) => pg.pgTable(name, columns as never, extra as never),
    increment: (name) => as(pg.integer(name).generatedAlwaysAsIdentity()),
    uuid: (name) => as(pg.uuid(name).defaultRandom()),
    index: (name, isUnique) => (isUnique ? pg.uniqueIndex(name) : pg.index(name)),
    column: (f, name) => {
      switch (f.kind) {
        case 'string':
          return f.values !== undefined
            ? as(pg.text(name, { enum: f.values.map(String) as [string, ...string[]] }))
            : f.maxLength === undefined
              ? as(pg.text(name))
              : as(pg.varchar(name, { length: f.maxLength }));
        case 'integer':
          return as(pg.integer(name));
        case 'number':
          return as(pg.doublePrecision(name));
        case 'bigint':
          return as(pg.bigint(name, { mode: 'bigint' }));
        case 'boolean':
          return as(pg.boolean(name));
        case 'date':
          return as(pg.timestamp(name, { withTimezone: true, mode: 'date', precision: 3 }));
        case 'array':
        case 'map':
        case 'embedded':
        case 'object':
        case 'unknown':
          return as(pg.jsonb(name));
      }
    },
  },
  mysql: {
    table: (name, columns, extra) => my.mysqlTable(name, columns as never, extra as never),
    increment: (name) => as(my.int(name).autoincrement()),
    uuid: (name) => as(my.varchar(name, { length: 36 }).$defaultFn(() => randomUUID())),
    index: (name, isUnique) => (isUnique ? my.uniqueIndex(name) : my.index(name)),
    column: (f, name) => {
      switch (f.kind) {
        case 'string':
          return f.values !== undefined
            ? as(my.mysqlEnum(name, f.values.map(String) as [string, ...string[]]))
            : f.maxLength === undefined
              ? as(my.text(name))
              : as(my.varchar(name, { length: f.maxLength }));
        case 'integer':
          return as(my.int(name));
        case 'number':
          return as(my.double(name));
        case 'bigint':
          return as(my.bigint(name, { mode: 'bigint' }));
        case 'boolean':
          return as(my.boolean(name));
        case 'date':
          return as(my.datetime(name, { mode: 'date', fsp: 3 }));
        case 'array':
        case 'map':
        case 'embedded':
        case 'object':
        case 'unknown':
          return as(my.json(name));
      }
    },
  },
  sqlite: {
    table: (name, columns, extra) => lite.sqliteTable(name, columns as never, extra as never),
    increment: (name) => as(lite.integer(name).primaryKey({ autoIncrement: true })),
    uuid: (name) => as(lite.text(name).$defaultFn(() => randomUUID())),
    index: (name, isUnique) => (isUnique ? lite.uniqueIndex(name) : lite.index(name)),
    column: (f, name) => {
      switch (f.kind) {
        case 'string':
          return f.values !== undefined
            ? as(lite.text(name, { enum: f.values.map(String) as [string, ...string[]] }))
            : f.maxLength === undefined
              ? as(lite.text(name))
              : as(lite.text(name, { length: f.maxLength }));
        case 'integer':
          return as(lite.integer(name));
        case 'number':
          return as(lite.real(name));
        case 'bigint':
          return as(lite.blob(name, { mode: 'bigint' }));
        case 'boolean':
          return as(lite.integer(name, { mode: 'boolean' }));
        case 'date':
          return as(lite.integer(name, { mode: 'timestamp_ms' }));
        case 'array':
        case 'map':
        case 'embedded':
        case 'object':
        case 'unknown':
          return as(lite.text(name, { mode: 'json' }));
      }
    },
  },
};

/** Builds Drizzle tables from DTO classes with `@Field` and the Drizzle decorators. */
export interface DrizzleTableBuilder {
  /**
   * The table of a class on a database type: a column per `@Field` (arrays, maps, embedded classes
   * and objects as JSON), not null when the type allows neither `undefined` nor `null`, the
   * primary key and the indexes. The same class and type give the same table.
   * @throws {DeveloperError} `leyyo.orm.no-fields`, `leyyo.orm.drizzle.not-a-table`,
   * `leyyo.orm.drizzle.no-primary-key`.
   */
  of(cls: AnyClass, type?: OrmDrizzleType): Table;
}

class DrizzleTableBuilderImpl implements DrizzleTableBuilder {
  private readonly _tables = new Map<OrmDrizzleType, Map<AnyClass, Table>>();

  of(cls: AnyClass, type: OrmDrizzleType = 'postgres'): Table {
    let byClass = this._tables.get(type);
    if (byClass === undefined) {
      byClass = new Map();
      this._tables.set(type, byClass);
    }
    let table = byClass.get(cls);
    if (table === undefined) {
      table = this._build(cls, type);
      byClass.set(cls, table);
    }
    return table;
  }

  private _build(cls: AnyClass, type: OrmDrizzleType): Table {
    const [meta] = optionsOf(cls, tableDef);
    if (meta === undefined) {
      throw new DeveloperError(
        'leyyo.orm.drizzle.not-a-table',
        `${cls.name} needs @DrizzleTable to be a Drizzle table`,
        {
          owner: cls.name,
          hint: 'drizzleTables.of(...) builds tables only from classes marked with @DrizzleTable, which carries the table name.',
          fix: `Mark the class: @DrizzleTable('${snakeOf(cls.name)}') class ${cls.name} { ... }, or pass a class that has it.`,
        },
      );
    }
    const dialect = DIALECTS[type];
    const name = meta.table ?? snakeOf(cls.name);
    const fields = ormModel.fields(cls);
    const columns: Record<string, ColumnBuilder> = {};
    let hasKey = false;
    for (const field of fields) {
      const column = snakeOf(field.name);
      const [primary] = optionsOf(cls, primaryDef, field.name);
      if (primary !== undefined) {
        hasKey = true;
        const key =
          primary.generated === 'increment'
            ? dialect.increment(column)
            : primary.generated === 'uuid'
              ? dialect.uuid(column)
              : dialect.column(field, column);
        // SQLite's autoincrement is a primary key already.
        columns[field.name] =
          type === 'sqlite' && primary.generated === 'increment' ? key : key.primaryKey();
        continue;
      }
      const built = dialect.column(field, column);
      columns[field.name] = field.isRequired ? built.notNull() : built;
    }
    if (!hasKey) {
      throw new DeveloperError(
        'leyyo.orm.drizzle.no-primary-key',
        `${cls.name} needs a field with @PrimaryKey`,
        {
          owner: cls.name,
          hint: 'Every table needs a primary key, so the rows can be found, updated and listed by id.',
          fix: "Mark the id field: @Field('leyyo.core.Integer') @PrimaryKey({ generated: 'increment' }) id!: number; (or generated: 'uuid', or none).",
        },
      );
    }
    const indexes: { fields: readonly string[]; isUnique: boolean; name?: string }[] = [];
    for (const field of fields) {
      for (const index of optionsOf(cls, indexDef, field.name)) {
        indexes.push({ ...index, fields: [field.name], isUnique: index.isUnique === true });
      }
    }
    for (const index of optionsOf(cls, indexDef)) {
      if (index.fields !== undefined) {
        indexes.push({ ...index, fields: index.fields, isUnique: index.isUnique === true });
      }
    }
    return dialect.table(name, columns, (t) =>
      indexes.map((index) =>
        dialect
          .index(index.name ?? `${name}_${index.fields.map(snakeOf).join('_')}_idx`, index.isUnique)
          .on(...index.fields.map((f) => t[f])),
      ),
    );
  }
}

/** Builds the Drizzle tables of DTO classes: `drizzleTables.of(Note, 'mysql')`. */
export const drizzleTables: DrizzleTableBuilder = new DrizzleTableBuilderImpl();
