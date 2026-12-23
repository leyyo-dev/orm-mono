import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import {
  OrmTypeorm,
  OrmTypeormHost,
  PrimaryKey,
  TypeormEntity,
  typeormSchemas,
  typeorms,
  typeorm,
  type OrmTypeormType,
} from '@leyyo/orm-typeorm';
import { MaxLength } from '@leyyo/rule-validator';
import * as leyyoSql from '@leyyo/sql';
import { ormErrorMapper } from '@leyyo/orm';

import { serverOf } from '../../../test/support.ts';

class Meta {
  @Field('leyyo.core.PlainText')
  source!: string;
}

@TypeormEntity('orm_typeorm_db_note')
class OrmTypeormDbNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(80)
  title!: string;
  @Field('leyyo.core.PlainText | null')
  body!: string | null;
  @Field("'open' | 'done'")
  state!: 'open' | 'done';
  @Field('boolean')
  isPinned!: boolean;
  @Field('number')
  score!: number;
  @Field('bigint')
  views!: bigint;
  @Field('date')
  at!: Date;
  @Field('List<leyyo.core.PlainText>')
  tags!: string[];
  @Field(Meta)
  meta!: Meta;
}

@TypeormEntity('orm_typeorm_serial_note')
class OrmTypeormSerialNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(20)
  title!: string;
}

afterEach(() => {
  typeorms.$testReset();
});

/** Creates the table, writes and reads a note with every kind of column, and drops the table. */
async function roundTrip(type: OrmTypeormType, options: object): Promise<void> {
  const item = OrmTypeorm.create()
    .configure(type, options as never)
    .entities(OrmTypeormDbNote)
    .native({ synchronize: true })
    .attach();
  const host = new OrmTypeormHost();
  await host.resolve();
  try {
    await item.ping();
    const notes = item.repository(OrmTypeormDbNote);
    const at = new Date('2026-11-08T10:20:30.000Z');
    const saved = await notes.save(
      notes.create({
        title: 'Every column',
        body: null,
        state: 'open',
        isPinned: true,
        score: 1.5,
        views: 12345678901n,
        at,
        tags: ['a', 'b'],
        meta: { source: 'test' },
      }),
    );
    const found = await notes.findOneByOrFail({ id: saved.id });
    testMatch.like(found, {
      title: 'Every column',
      body: null,
      state: 'open',
      isPinned: true,
      score: 1.5,
      views: 12345678901n,
      tags: ['a', 'b'],
      meta: { source: 'test' },
    });
    assert.equal(found.at.getTime(), at.getTime());
  } finally {
    const runner = item.native.createQueryRunner();
    await runner.dropTable('orm_typeorm_db_note', true);
    await runner.release();
    await host.close();
  }
}

describe('column types', () => {
  test('[orm-t159] are written for each database', () => {
    const column = (type: OrmTypeormType, name: string): unknown => {
      const columns: Readonly<Record<string, unknown>> = typeormSchemas.options(
        OrmTypeormDbNote,
        type,
      ).columns;
      return columns[name];
    };
    testMatch.like(column('postgres', 'tags'), { type: 'text', array: true });
    testMatch.like(column('mysql', 'tags'), { type: 'json' });
    testMatch.like(column('mssql', 'body'), { type: 'nvarchar', length: 'MAX' });
    testMatch.like(column('oracle', 'isPinned'), { type: 'number', precision: 1 });
    testMatch.like(column('sqlite', 'state'), {
      type: 'simple-enum',
      enum: ['open', 'done'],
    });
    assert.notEqual(
      typeormSchemas.of(OrmTypeormDbNote, 'mysql'),
      typeormSchemas.of(OrmTypeormDbNote),
    );
  });
});

describe('SQLite', () => {
  test('[orm-t160] runs on better-sqlite3 with every kind of column', async () => {
    await roundTrip('sqlite', { file: vitestKit.tempFolder({}).pathOf('notes.db') });
  });

  test('[orm-t161] a rolled-back transaction never takes a write of another caller with it', async () => {
    const item = OrmTypeorm.create()
      .configure('sqlite', { file: vitestKit.tempFolder({}).pathOf('serial.db') })
      .entities(OrmTypeormSerialNote)
      .native({ synchronize: true })
      .attach();
    const host = new OrmTypeormHost();
    await host.resolve();
    try {
      const notes = item.repository(OrmTypeormSerialNote);
      const rolledBack = item.native.transaction(async (manager) => {
        await manager.save(manager.create(OrmTypeormSerialNote, { title: 'inside' }));
        // A repository inside the work runs at once, as before: it never waits for itself.
        assert.equal(await notes.count(), 1);
        await testTool.settle(50);
        throw new Error('roll back');
      });
      await testTool.settle(10);
      await notes.save(notes.create({ title: 'outside' }));
      await assert.rejects(rolledBack, /roll back/);
      testMatch.same(
        (await notes.find()).map((n) => n.title),
        ['outside'],
      );
      // Two transactions at once: each commits its own rows.
      await Promise.all(
        ['first', 'second'].map((title) =>
          item.native.transaction(async (manager) => {
            await manager.save(manager.create(OrmTypeormSerialNote, { title }));
            await testTool.settle(10);
          }),
        ),
      );
      assert.equal(await notes.count(), 3);
    } finally {
      await host.close();
    }
  });

  test('[orm-t162] a second resolve while one runs opens one data source; a close during it closes that one', async () => {
    const initialize = vi.spyOn(typeorm.DataSource.prototype, 'initialize');
    const destroy = vi.spyOn(typeorm.DataSource.prototype, 'destroy');
    try {
      const item = OrmTypeorm.create()
        .configure('sqlite', { file: vitestKit.tempFolder({}).pathOf('once.db') })
        .entities(OrmTypeormSerialNote)
        .attach();
      const first = item.resolve();
      const second = item.resolve();
      const closing = item.close();
      await Promise.all([first, second, closing]);
      assert.equal(initialize.mock.calls.length, 1);
      assert.equal(destroy.mock.calls.length, 1);
      assert.equal(
        testTool.codeOf(() => item.native),
        'leyyo.orm.not-resolved',
      );
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('MySQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-typeorm',
    target: 'MySQL 8.4 (mysql:8.4)',
    kind: 'container',
  });
  test('[orm-t163] writes and reads every kind of column', async () => {
    await roundTrip('mysql', serverOf('SQL_MYSQL'));
  });
});

describe.skipIf(testTool.envOf('SQL_MSSQL')['host'] === undefined)('SQL Server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-typeorm',
    target: 'SQL Server 2025 (mcr.microsoft.com/mssql/server:2025-latest)',
    kind: 'container',
  });
  test('[orm-t164] writes and reads every kind of column', async () => {
    await roundTrip('mssql', serverOf('SQL_MSSQL'));
  });
});

describe.skipIf(testTool.envOf('SQL_ORACLE')['host'] === undefined)('Oracle server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-typeorm',
    target: 'Oracle Database 23ai Free (gvenzl/oracle-free:23-slim)',
    kind: 'container',
  });
  test('[orm-t165] writes and reads every kind of column', async () => {
    await roundTrip('oracle', serverOf('SQL_ORACLE'));
  });
});

describe('database errors', () => {
  test('[orm-t166] a taken key maps to the duplicate class of @leyyo/sql, not QueryFailedError', async () => {
    const duplicate = ormErrorMapper.sqlClassesOf(leyyoSql).duplicate;
    const item = OrmTypeorm.create()
      .configure('sqlite', { file: vitestKit.tempFolder({}).pathOf('keys.db') })
      .entities(OrmTypeormDbNote)
      .attach();
    const host = new OrmTypeormHost();
    await host.resolve();
    try {
      await item.native.query('CREATE TABLE orm_typeorm_key (id INTEGER PRIMARY KEY)');
      await item.native.query('INSERT INTO orm_typeorm_key (id) VALUES (1)');
      const error: unknown = await item.native
        .query('INSERT INTO orm_typeorm_key (id) VALUES (1)')
        .catch((e: unknown) => e);
      // The classes of the mapper are typed by their `from` only; they are classes all the same.
      assert.ok(
        item.mapError(error) instanceof
          (duplicate as unknown as abstract new (...args: never[]) => object),
      );
      // The message has the params of its class, no placeholder left.
      const { message } = item.mapError(error) as Error;
      assert.ok(!message.includes('{{'), message);
      // better-sqlite3 names the table and the column in its message: both reach the params.
      const { params } = item.mapError(error) as Error & { params: Record<string, unknown> };
      testMatch.like(params, { table: 'orm_typeorm_key', fields: ['id'] });
    } finally {
      await host.close();
    }
  });
});
