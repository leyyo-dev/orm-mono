import { describe, expect, it } from 'vitest';
import { testResets } from '@leyyo/core';
import '@leyyo/orm-typeorm';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/orm-typeorm', () => import('@leyyo/orm-typeorm'));

describe('[1.2] test resets', () => {
  it('[1.2.1] the metrics register their reset under the name of this package', () => {
    expect(testResets.names).toContain('leyyo.orm-typeorm.metrics');
  });
});
