import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { arrayType, classNode, Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { ormModel } from '@leyyo/orm';
import { Matches, Max, MaxLength, Min } from '@leyyo/rule-validator';

class Address {
  @Field('leyyo.core.PlainText')
  city!: string;
}

class Person {
  @Field('leyyo.core.PlainText')
  @MaxLength(100)
  @Matches(/^[A-Z]/)
  name!: string;
  @Field('leyyo.core.Integer')
  @Min(0)
  @Max(150)
  age!: number;
  @Field('number | undefined')
  score?: number;
  @Field('boolean | null')
  isActive!: boolean | null;
  @Field('date')
  bornAt!: Date;
  @Field('bigint')
  balance!: bigint;
  @Field("'draft' | 'sent'")
  status!: 'draft' | 'sent';
  @Field('List<leyyo.core.PlainText>')
  tags!: string[];
  @Field('Record<leyyo.core.PlainText, leyyo.core.Integer>')
  counts!: Record<string, number>;
  @Field(Address)
  address!: Address;
  @Field(arrayType(classNode(Address)))
  history!: Address[];
  @Field('unknown')
  extra!: unknown;
}

class Empty {
  name = 'no field';
}

describe('model of a DTO class', () => {
  const byName = new Map(ormModel.fields(Person).map((f) => [f.name, f]));

  test('[orm-t38] reads the kinds of the built-in types', () => {
    assert.equal(byName.get('name')?.kind, 'string');
    assert.equal(byName.get('age')?.kind, 'integer');
    assert.equal(byName.get('score')?.kind, 'number');
    assert.equal(byName.get('isActive')?.kind, 'boolean');
    assert.equal(byName.get('bornAt')?.kind, 'date');
    assert.equal(byName.get('balance')?.kind, 'bigint');
    assert.equal(byName.get('extra')?.kind, 'unknown');
  });

  test('[orm-t39] tells required, optional and nullable fields apart', () => {
    testMatch.like(byName.get('name'), { isRequired: true, isNullable: false });
    testMatch.like(byName.get('score'), { isRequired: false, isNullable: false });
    testMatch.like(byName.get('isActive'), { isRequired: false, isNullable: true });
  });

  test('[orm-t40] takes the limits of the validators', () => {
    testMatch.like(byName.get('name'), { maxLength: 100, pattern: '^[A-Z]' });
    testMatch.like(byName.get('age'), { minimum: 0, maximum: 150 });
  });

  test('[orm-t41] reads literal values, collections, maps and embedded classes', () => {
    testMatch.like(byName.get('status'), { kind: 'string', values: ['draft', 'sent'] });
    testMatch.like(byName.get('tags'), { kind: 'array', item: { kind: 'string' } });
    testMatch.like(byName.get('counts'), { kind: 'map', item: { kind: 'integer' } });
    testMatch.like(byName.get('address'), { kind: 'embedded', target: Address });
    testMatch.like(byName.get('history'), {
      kind: 'array',
      item: { kind: 'embedded', target: Address },
    });
  });

  test('[orm-t42] a class without @Field is a developer error', () => {
    assert.equal(
      testTool.codeOf(() => ormModel.fields(Empty)),
      'leyyo.orm.no-fields',
    );
  });

  test('[orm-t221] a field type no module defines is a developer error, never a JSON column (orm-5)', () => {
    class Note {
      @Field('text')
      body!: string;
    }
    class Counter {
      @Field('integer | undefined')
      hits?: number;
    }
    assert.equal(
      testTool.codeOf(() => ormModel.fields(Note)),
      'leyyo.orm.unknown-field-type',
    );
    assert.equal(
      testTool.codeOf(() => ormModel.fields(Counter)),
      'leyyo.orm.unknown-field-type',
    );
  });
});
