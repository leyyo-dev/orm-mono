import { describe, expect, it, vi } from 'vitest';
import { packageGuard, testResets, type DeveloperError } from '@leyyo/core';
import '@leyyo/orm-sequelize';

describe('[1.1] one copy per process', () => {
  it('[1.1.1] the key is set on globalThis under the shared symbol', () => {
    expect(
      (globalThis as Record<symbol, unknown>)[Symbol.for('@leyyo/orm-sequelize/registry')],
    ).toBe(true);
    expect(packageGuard.has('@leyyo/orm-sequelize')).toBe(true);
  });

  it('[1.1.2] importing the package again throws a duplicate-package error with its name', async () => {
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    const error = await import('@leyyo/orm-sequelize').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as DeveloperError).code).toBe('leyyo.core.package.duplicate');
    expect((error as DeveloperError).params['packageName']).toBe('@leyyo/orm-sequelize');
  });
});

describe('[1.2] test resets', () => {
  it('[1.2.1] the metrics register their reset under the name of this package', () => {
    expect(testResets.names).toContain('leyyo.orm-sequelize.metrics');
  });
});
