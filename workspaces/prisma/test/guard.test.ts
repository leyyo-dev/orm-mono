import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testResets } from '@leyyo/core';
import '@leyyo/orm-prisma';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/orm-prisma', () => import('@leyyo/orm-prisma'));

describe('test resets', () => {
  test('[orm-t121] the metrics register their reset under the name of this package', () => {
    assert.ok(testResets.names.includes('leyyo.orm-prisma.metrics'));
  });
});
