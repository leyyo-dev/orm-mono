import { describe, expect, it } from 'vitest';
import { arrayType, classNode, Field, type DeveloperError } from '@leyyo/core';
import { ormModel } from '@leyyo/orm';
import { Matches, Max, MaxLength, Min } from '@leyyo/rule-validator';

class Address {
  @Field('text') city!: string;
}

class Person {
  @Field('text') @MaxLength(100) @Matches(/^[A-Z]/) name!: string;
  @Field('integer') @Min(0) @Max(150) age!: number;
  @Field('number | undefined') score?: number;
  @Field('boolean | null') isActive!: boolean | null;
  @Field('date') bornAt!: Date;
  @Field('bigint') balance!: bigint;
  @Field("'draft' | 'sent'") status!: 'draft' | 'sent';
  @Field('List<text>') tags!: string[];
  @Field('Record<text, integer>') counts!: Record<string, number>;
  @Field(Address) address!: Address;
  @Field(arrayType(classNode(Address))) history!: Address[];
  @Field('unknown') extra!: unknown;
}

class Empty {
  name = 'no field';
}

describe('[3.1] model of a DTO class', () => {
  const byName = new Map(ormModel.fields(Person).map((f) => [f.name, f]));

  it('[3.1.1] reads the kinds of the built-in types', () => {
    expect(byName.get('name')?.kind).toBe('string');
    expect(byName.get('age')?.kind).toBe('integer');
    expect(byName.get('score')?.kind).toBe('number');
    expect(byName.get('isActive')?.kind).toBe('boolean');
    expect(byName.get('bornAt')?.kind).toBe('date');
    expect(byName.get('balance')?.kind).toBe('bigint');
    expect(byName.get('extra')?.kind).toBe('unknown');
  });

  it('[3.1.2] tells required, optional and nullable fields apart', () => {
    expect(byName.get('name')).toMatchObject({ isRequired: true, isNullable: false });
    expect(byName.get('score')).toMatchObject({ isRequired: false, isNullable: false });
    expect(byName.get('isActive')).toMatchObject({ isRequired: false, isNullable: true });
  });

  it('[3.1.3] takes the limits of the validators', () => {
    expect(byName.get('name')).toMatchObject({ maxLength: 100, pattern: '^[A-Z]' });
    expect(byName.get('age')).toMatchObject({ minimum: 0, maximum: 150 });
  });

  it('[3.1.4] reads literal values, collections, maps and embedded classes', () => {
    expect(byName.get('status')).toMatchObject({ kind: 'string', values: ['draft', 'sent'] });
    expect(byName.get('tags')).toMatchObject({ kind: 'array', item: { kind: 'string' } });
    expect(byName.get('counts')).toMatchObject({ kind: 'map', item: { kind: 'integer' } });
    expect(byName.get('address')).toMatchObject({ kind: 'embedded', target: Address });
    expect(byName.get('history')).toMatchObject({
      kind: 'array',
      item: { kind: 'embedded', target: Address },
    });
  });

  it('[3.1.5] a class without @Field is a developer error', () => {
    let error: DeveloperError | undefined;
    try {
      ormModel.fields(Empty);
    } catch (e) {
      error = e as DeveloperError;
    }
    expect(error?.code).toBe('leyyo.orm.no-fields');
  });
});
