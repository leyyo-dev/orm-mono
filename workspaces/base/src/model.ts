import {
  classOfNode,
  DeveloperError,
  fieldsOf,
  resolveType,
  type AnyClass,
  type FieldSpec,
  type LiteralValue,
  type RefNode,
  type TypeNode,
} from '@leyyo/core';
import type { OrmFieldKind } from './orm-field-kind.ts';

/** The limits the validators of a field set, read from their JSON Schema parts. */
export interface OrmFieldLimits {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly pattern?: string;
}

/** A value type of a field: its kind and, by kind, what it holds. */
export interface OrmValueModel extends OrmFieldLimits {
  readonly kind: OrmFieldKind;
  /** The values of a union of literals (`'draft' | 'sent'`, a literal's type). */
  readonly values?: readonly LiteralValue[];
  /** The items of an `array`, the values of a `map`. */
  readonly item?: OrmValueModel;
  /** The DTO class of an `embedded` value. */
  readonly target?: AnyClass;
}

/** A field of a DTO class, as the adapters build their schemas from it. */
export interface OrmFieldModel extends OrmValueModel {
  readonly name: string;
  /** The type allows neither `undefined` nor `null`. */
  readonly isRequired: boolean;
  /** The type allows `null`. */
  readonly isNullable: boolean;
  /** The field as `@leyyo/core` keeps it, for what an adapter reads beyond the model. */
  readonly spec: FieldSpec;
}

/** The kinds of the built-in types of `@leyyo/core`. */
const KINDS: Readonly<Record<string, OrmFieldKind>> = {
  string: 'string',
  'leyyo.core.PlainText': 'string',
  number: 'number',
  'leyyo.core.Integer': 'integer',
  bigint: 'bigint',
  boolean: 'boolean',
  date: 'date',
  object: 'object',
  Array: 'array',
  List: 'array',
  Set: 'array',
  Map: 'map',
  Record: 'map',
};

/** The JSON Schema keywords that become limits. */
const LIMITS = ['minLength', 'maxLength', 'minimum', 'maximum', 'pattern'] as const;

/** Reads the `@Field`s of a DTO class into the models the adapters build their schemas from. */
export interface OrmModelReader {
  /**
   * The fields of a class, in the order they are declared, with the limits of their validators.
   * @throws {DeveloperError} `leyyo.orm.no-fields` for a class without `@Field`.
   */
  fields(cls: AnyClass): readonly OrmFieldModel[];
}

class OrmModelReaderImpl implements OrmModelReader {
  fields(cls: AnyClass): readonly OrmFieldModel[] {
    const specs = fieldsOf(cls);
    if (specs.length === 0) {
      throw new DeveloperError('leyyo.orm.no-fields', `${cls.name} has no @Field`, {
        owner: cls.name,
        hint: 'The adapters build their schemas from the @Field properties of a DTO class; a class without them has no columns.',
        fix: `Mark the properties of ${cls.name} with @Field: @Field('leyyo.core.PlainText') title!: string; or pass the class that carries them.`,
      });
    }
    return specs.map((spec) => this._field(cls, spec));
  }

  private _field(cls: AnyClass, spec: FieldSpec): OrmFieldModel {
    const members = spec.node.kind === 'union' ? spec.node.items : [spec.node];
    const isOptional = members.some((i) => i.kind === 'ref' && i.name === 'undefined');
    const isNullable = members.some((i) => i.kind === 'literal' && i.value === null);
    const present = members.filter(
      (i) =>
        !(i.kind === 'ref' && i.name === 'undefined') &&
        !(i.kind === 'literal' && i.value === null),
    );
    return {
      name: spec.name,
      ...this._union(present, cls, spec.name),
      ...this._limits(cls, spec),
      isRequired: !isOptional && !isNullable,
      isNullable,
      spec,
    };
  }

  private _union(items: readonly TypeNode[], cls: AnyClass, field: string): OrmValueModel {
    const [only] = items;
    if (items.length === 1 && only !== undefined) {
      return this._value(only, cls, field);
    }
    if (items.length > 0 && items.every((i) => i.kind === 'literal')) {
      return this._literals(items.map((i) => i.value));
    }
    return { kind: 'unknown' };
  }

  /** A union of literals: their values, and their kind when they all have the same one. */
  private _literals(values: readonly LiteralValue[]): OrmValueModel {
    const kinds = new Set(values.map((v) => typeof v));
    const [only] = kinds;
    const kind: OrmFieldKind =
      kinds.size === 1 && (only === 'string' || only === 'number' || only === 'boolean')
        ? only
        : 'unknown';
    return { kind, values };
  }

  private _value(node: TypeNode, cls: AnyClass, field: string): OrmValueModel {
    switch (node.kind) {
      case 'literal':
        return this._literals([node.value]);
      case 'array':
        return { kind: 'array', item: this._value(node.item, cls, field) };
      case 'union':
        return this._union(node.items, cls, field);
      case 'tuple':
      case 'intersection':
        return { kind: 'unknown' };
      case 'ref':
        return this._ref(node, cls, field);
    }
  }

  private _ref(node: RefNode, cls: AnyClass, field: string): OrmValueModel {
    const target = classOfNode(node) as AnyClass | undefined;
    if (target !== undefined) {
      return { kind: 'embedded', target };
    }
    const kind = KINDS[node.name];
    if (kind === undefined) {
      this._check(node.name, cls, field);
      return { kind: 'unknown' };
    }
    if (kind === 'array') {
      const [item] = node.args;
      return item === undefined ? { kind } : { kind, item: this._value(item, cls, field) };
    }
    if (kind === 'map') {
      const value = node.args[1];
      return value === undefined ? { kind } : { kind, item: this._value(value, cls, field) };
    }
    return { kind };
  }

  /**
   * A type name the platform does not know (`@Field('text')`, `@Field('integer')`) is refused:
   * read as `unknown`, every adapter would store it as JSON without a word.
   * @throws {DeveloperError} `leyyo.orm.unknown-field-type`.
   */
  private _check(name: string, cls: AnyClass, field: string): void {
    try {
      resolveType(name);
    } catch (e) {
      if (!(e instanceof DeveloperError) || e.code !== 'leyyo.core.type.unknown') {
        throw e;
      }
      throw new DeveloperError(
        'leyyo.orm.unknown-field-type',
        `${cls.name}.${field} has a type no module defines: "${name}"`,
        {
          owner: cls.name,
          field,
          type: name,
          cause: e,
          hint: 'A field type is a type name of the platform (leyyo.core.PlainText, leyyo.core.Integer, number, boolean, date, a DTO class, an enum or a literal); a database word such as text or integer is none, and would be stored as JSON.',
          fix: `Write a type name of the platform in @Field of ${cls.name}.${field}, e.g. @Field('leyyo.core.PlainText') or @Field('leyyo.core.Integer'), or import the module that defines ${name}.`,
        },
      );
    }
  }

  /** The limits the validators of the field give in their JSON Schema parts. */
  private _limits(cls: AnyClass, spec: FieldSpec): OrmFieldLimits {
    const limits: Record<string, number | string> = {};
    for (const rule of spec.validators) {
      if (rule.scope !== 'self') {
        continue;
      }
      const part = rule.spec.properties?.['json-schema']?.(rule.options, {
        direction: 'input',
        owner: cls,
        field: spec.name,
        scope: 'self',
        node: spec.node,
      });
      for (const key of LIMITS) {
        const value = part?.[key];
        if (typeof value === 'number' || typeof value === 'string') {
          limits[key] = value;
        }
      }
    }
    return limits;
  }
}

/** The reader of the `@Field`s of DTO classes: `ormModel.fields(User)`. */
export const ormModel: OrmModelReader = new OrmModelReaderImpl();
