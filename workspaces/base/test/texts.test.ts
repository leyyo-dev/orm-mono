import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { getFqn } from '@leyyo/core';
import {
  OrmErrorKindItems,
  OrmFieldKindItems,
  OrmIdTypeItems,
  OrmOnDeleteItems,
  OrmRelationKindItems,
  OrmResultItems,
  OrmUnavailableError,
} from '@leyyo/orm';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[5.1] en texts', () => {
  test('[5.1.1] every literal value has a text', () => {
    const check = (fqn: string, items: readonly string[]): void => {
      // The list carries the FQN its texts are under.
      assert.equal(getFqn(items), fqn, fqn);
      testMatch.same(Object.keys(texts[fqn] ?? {}).sort(), [...items].sort(), fqn);
    };
    check('leyyo.orm.OrmResult', OrmResultItems);
    check('leyyo.orm.OrmIdType', OrmIdTypeItems);
    check('leyyo.orm.OrmFieldKind', OrmFieldKindItems);
    check('leyyo.orm.OrmOnDelete', OrmOnDeleteItems);
    check('leyyo.orm.OrmRelationKind', OrmRelationKindItems);
    check('leyyo.orm.OrmErrorKind', OrmErrorKindItems);
  });

  test('[5.1.2] every error class has a text', () => {
    testMatch.same(texts['leyyo.orm.error'], {
      [OrmUnavailableError.name]: 'The {{kind}} instance {{name}} is unavailable ({{op}})',
    });
  });
});
