import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testResets } from '@leyyo/core';
import '@leyyo/orm-mongoose';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/orm-mongoose', () => import('@leyyo/orm-mongoose'));

describe('[1.2] test resets', () => {
  test('[1.2.1] the metrics register their reset under the name of this package', () => {
    assert.ok(testResets.names.includes('leyyo.orm-mongoose.metrics'));
  });
});
