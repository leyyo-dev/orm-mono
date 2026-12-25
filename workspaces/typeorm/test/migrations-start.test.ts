import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, Container, Field, Lifecycle, Registry } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import type { typeorm } from '@leyyo/orm-typeorm';
import {
  OrmTypeorm,
  OrmTypeormHost,
  PrimaryKey,
  TypeormEntity,
  typeorms,
} from '@leyyo/orm-typeorm';
import { OrmUnavailableError } from '@leyyo/orm';

@TypeormEntity('orm_typeorm_start_note')
class OrmTypeormStartNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

/** A migration that takes longer than an open and a hook may take. */
class OrmTypeormStart1766534400001 implements typeorm.MigrationInterface {
  async up(runner: typeorm.QueryRunner): Promise<void> {
    await testTool.settle(600);
    await runner.query('CREATE TABLE started (n INTEGER)');
  }

  down(): Promise<void> {
    return Promise.resolve();
  }
}

/** A migration that fails. */
class OrmTypeormBroken1766534400002 implements typeorm.MigrationInterface {
  up(): Promise<void> {
    return Promise.reject(new OrmUnavailableError({ kind: 'typeorm', name: 'main', op: 'test' }));
  }

  down(): Promise<void> {
    return Promise.resolve();
  }
}

afterEach(() => {
  typeorms.$testReset();
  connections.$testReset();
  config.$testReset();
});

describe('migrations at start', () => {
  test('[orm-t274] a migration longer than CONNECTIONS_OPEN_TIMEOUT_MS and the hook limit of the lifecycle does not stop the start', async () => {
    config.load({ sources: [testTool.source({ CONNECTIONS_OPEN_TIMEOUT_MS: '200' })] });
    const item = OrmTypeorm.create()
      .configure('sqlite', { file: ':memory:' })
      .entities(OrmTypeormStartNote)
      .native({ migrations: [OrmTypeormStart1766534400001], migrationsRun: true })
      .attach();
    const lifecycle = new Lifecycle({
      hookTimeoutMs: 300,
      container: new Container({ classes: [OrmTypeormHost] }),
      registry: new Registry(),
    });
    assert.equal(await testTool.rejectionOf(lifecycle.start()), undefined);
    try {
      const rows: unknown[] = await item.native.query(
        "SELECT 1 FROM sqlite_master WHERE name = 'started'",
      );
      assert.equal(rows.length, 1);
    } finally {
      await lifecycle.stop();
    }
  });

  test('[orm-t279] a migration that fails stops the start and leaves nothing open; the next try opens again', async () => {
    const item = OrmTypeorm.create()
      .configure('sqlite', { file: ':memory:' })
      .entities(OrmTypeormStartNote)
      .native({ migrations: [OrmTypeormBroken1766534400002], migrationsRun: true })
      .attach();
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.ok(
        (await testTool.rejectionOf(new OrmTypeormHost().resolve())) instanceof OrmUnavailableError,
      );
      assert.throws(() => item.native);
    }
  });
});
