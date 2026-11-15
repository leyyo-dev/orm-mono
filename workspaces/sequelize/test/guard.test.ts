import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testResets } from '@leyyo/core';
import '@leyyo/orm-sequelize';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/orm-sequelize', () => import('@leyyo/orm-sequelize'));

describe('[1.2] test resets', () => {
  test('[1.2.1] the metrics register their reset under the name of this package', () => {
    assert.ok(testResets.names.includes('leyyo.orm-sequelize.metrics'));
  });
});
