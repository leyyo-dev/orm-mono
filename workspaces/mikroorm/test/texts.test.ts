import { describe, expect, it } from 'vitest';
import { getFqn } from '@leyyo/core';
import { MikroormRelationKindItems } from '@leyyo/orm-mikroorm';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[4.1] en texts', () => {
  it('[4.1.1] every literal value has a text', () => {
    const check = (fqn: string, items: readonly string[]): void => {
      // The list carries the FQN its texts are under.
      expect(getFqn(items), fqn).toBe(fqn);
      expect(Object.keys(texts[fqn] ?? {}).sort(), fqn).toEqual([...items].sort());
    };
    check('leyyo.orm.MikroormRelationKind', MikroormRelationKindItems);
  });
});
