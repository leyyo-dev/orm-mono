import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testResets } from '@leyyo/core';
import '@leyyo/orm-mikroorm';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/orm-mikroorm', () => import('@leyyo/orm-mikroorm'));

describe('test resets', () => {
  test('[orm-t87] the metrics register their reset under the name of this package', () => {
    assert.ok(testResets.names.includes('leyyo.orm-mikroorm.metrics'));
  });
});
