import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testResets } from '@leyyo/core';
import '@leyyo/orm-typeorm';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/orm-typeorm', () => import('@leyyo/orm-typeorm'));

describe('test resets', () => {
  test('[orm-t167] the metrics register their reset under the name of this package', () => {
    assert.ok(testResets.names.includes('leyyo.orm-typeorm.metrics'));
  });
});
