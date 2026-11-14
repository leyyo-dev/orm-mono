import { describe, expect, it } from 'vitest';
import { testResets } from '@leyyo/core';
import '@leyyo/orm-mikroorm';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/orm-mikroorm', () => import('@leyyo/orm-mikroorm'));

describe('[1.2] test resets', () => {
  it('[1.2.1] the metrics register their reset under the name of this package', () => {
    expect(testResets.names).toContain('leyyo.orm-mikroorm.metrics');
  });
});
