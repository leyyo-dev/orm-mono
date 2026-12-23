import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import {
  ormSequelizeMetrics,
  OrmSequelize,
  OrmSequelizeHost,
  PrimaryKey,
  sequelize,
  SequelizeModel,
  sequelizes,
  type OrmSequelizeType,
} from '@leyyo/orm-sequelize';
import { MaxLength } from '@leyyo/rule-validator';
import * as leyyoSql from '@leyyo/sql';
import { ormErrorMapper } from '@leyyo/orm';

import { infraReset, metricsRecorder, serverOf } from '../../../test/support.ts';

class Meta {
  @Field('leyyo.core.PlainText')
  source!: string;
}

@SequelizeModel('orm_sequelize_db_note')
class OrmSequelizeDbNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(80)
  title!: string;
  @Field('leyyo.core.PlainText | null')
  @MaxLength(200)
  body!: string | null;
  @Field("'open' | 'done'")
  state!: 'open' | 'done';
  @Field('boolean')
  isPinned!: boolean;
  @Field('number')
  score!: number;
  @Field('date')
  at!: Date;
  @Field(Meta)
  meta!: Meta;
}

afterEach(() => {
  sequelizes.$testReset();
  ormSequelizeMetrics.$testReset();
  infraReset();
});

/** Creates the table, writes and reads a note with every kind of column, and drops the table. */
async function roundTrip(type: OrmSequelizeType, options: object): Promise<void> {
  const item = OrmSequelize.create()
    .configure(type, options as never)
    .models(OrmSequelizeDbNote)
    .attach();
  const host = new OrmSequelizeHost();
  await host.resolve();
  const notes = item.model(OrmSequelizeDbNote);
  try {
    await item.ping();
    await notes.sync({ force: true });
    const at = new Date('2026-11-08T10:20:30.000Z');
    await notes.create({
      title: 'Every column',
      body: null,
      state: 'open',
      isPinned: true,
      score: 1.5,
      at,
      meta: { source: 'test' },
    });
    const record = await notes.findOne({ where: { title: 'Every column' } });
    const found = record?.toJSON<Record<string, unknown>>();
    testMatch.like(found, {
      title: 'Every column',
      body: null,
      state: 'open',
      isPinned: true,
      score: 1.5,
    });
    const meta = found?.['meta'];
    testMatch.same(typeof meta === 'string' ? JSON.parse(meta) : meta, { source: 'test' });
    assert.equal(new Date(found?.['at'] as string | Date).getTime(), at.getTime());
  } finally {
    await notes.drop();
    await host.close();
  }
}

/** Runs a function with the options of a SQLite file in a folder of its own. */
async function withSqlite(fn: (options: object) => Promise<void>): Promise<void> {
  await fn({ file: vitestKit.tempFolder({}).pathOf('notes.db') });
}

describe('SQLite', () => {
  test('[orm-t138] runs on sqlite3 with every kind of column', async () => {
    await withSqlite((options) => roundTrip('sqlite', options));
  });

  test('[orm-t139] measures the queries by their first keyword, failed ones too', async () => {
    const recorder = metricsRecorder();
    await withSqlite(async (options) => {
      const item = OrmSequelize.create()
        .configure('sqlite', options as never)
        .models(OrmSequelizeDbNote)
        .attach();
      const host = new OrmSequelizeHost();
      await host.resolve();
      try {
        await item.native.query('SELECT 1');
        await assert.rejects(item.native.query('SELECT * FROM no_such_table'));
      } finally {
        await host.close();
      }
    });
    testMatch.same(
      recorder.counted(),
      testMatch.someOf([
        'sequelize_queries_total connection=main,statement=select,result=ok',
        'sequelize_queries_total connection=main,statement=select,result=error',
      ]),
    );
  });

  test('[orm-t140] a second resolve while one runs opens one connection; a close during it closes that one', async () => {
    const authenticate = vi.spyOn(sequelize.Sequelize.prototype, 'authenticate');
    const close = vi.spyOn(sequelize.Sequelize.prototype, 'close');
    try {
      await withSqlite(async (options) => {
        const item = OrmSequelize.create()
          .configure('sqlite', options as never)
          .models(OrmSequelizeDbNote)
          .attach();
        await Promise.all([item.resolve(), item.resolve(), item.close()]);
        assert.equal(authenticate.mock.calls.length, 1);
        assert.equal(close.mock.calls.length, 1);
        assert.equal(
          testTool.codeOf(() => item.native),
          'leyyo.orm.not-resolved',
        );
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  test('[orm-t141] a rolled-back transaction never takes a write of another caller with it', async () => {
    await withSqlite(async (options) => {
      const item = OrmSequelize.create()
        .configure('sqlite', options as never)
        .models(OrmSequelizeDbNote)
        .attach();
      const host = new OrmSequelizeHost();
      await host.resolve();
      const notes = item.model(OrmSequelizeDbNote);
      const note = (title: string) => ({
        title,
        body: null,
        state: 'open',
        isPinned: false,
        score: 0,
        at: new Date(),
        meta: { source: 'test' },
      });
      try {
        await notes.sync({ force: true });
        const rolledBack = item.native.transaction(async (transaction) => {
          await notes.create(note('inside'), { transaction });
          await testTool.settle(50);
          throw new Error('roll back');
        });
        await testTool.settle(10);
        const outside = notes.create(note('outside'));
        await assert.rejects(rolledBack, /roll back/);
        await outside;
        testMatch.same(
          (await notes.findAll()).map((n) => n.get('title')),
          ['outside'],
        );
      } finally {
        await host.close();
      }
    });
  });
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('MySQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-sequelize',
    target: 'MySQL 8.4 (mysql:8.4)',
    kind: 'container',
  });
  test('[orm-t142] writes and reads every kind of column', async () => {
    await roundTrip('mysql', serverOf('SQL_MYSQL'));
  });
});

describe.skipIf(testTool.envOf('SQL_MSSQL')['host'] === undefined)('SQL Server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-sequelize',
    target: 'SQL Server 2025 (mcr.microsoft.com/mssql/server:2025-latest)',
    kind: 'container',
  });
  test('[orm-t143] writes and reads every kind of column', async () => {
    await roundTrip('mssql', serverOf('SQL_MSSQL'));
  });
});

describe.skipIf(testTool.envOf('SQL_ORACLE')['host'] === undefined)('Oracle server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-sequelize',
    target: 'Oracle Database 23ai Free (gvenzl/oracle-free:23-slim)',
    kind: 'container',
  });
  test('[orm-t144] writes and reads every kind of column', async () => {
    await roundTrip('oracle', serverOf('SQL_ORACLE'));
  });
});

describe('database errors', () => {
  test('[orm-t145] a taken key maps to the duplicate class of @leyyo/sql, not the library error', async () => {
    const duplicate = ormErrorMapper.sqlClassesOf(leyyoSql).duplicate;
    await withSqlite(async (options) => {
      const item = OrmSequelize.create()
        .configure('sqlite', options as never)
        .models(OrmSequelizeDbNote)
        .attach();
      const host = new OrmSequelizeHost();
      await host.resolve();
      try {
        await item.native.query('CREATE TABLE orm_sequelize_key (id INTEGER PRIMARY KEY)');
        await item.native.query('INSERT INTO orm_sequelize_key (id) VALUES (1)');
        const error: unknown = await item.native
          .query('INSERT INTO orm_sequelize_key (id) VALUES (1)')
          .catch((e: unknown) => e);
        // The classes of the mapper are typed by their `from` only; they are classes all the same.
        assert.ok(
          item.mapError(error) instanceof
            (duplicate as unknown as abstract new (...args: never[]) => object),
        );
        // The message has the params of its class, no placeholder left.
        testMatch.like((item.mapError(error) as { params: object }).params, {
          fields: ['id'],
        });
        const { message } = item.mapError(error) as Error;
        assert.ok(!message.includes('{{'), message);
        const other = new Error('not of a database');
        assert.equal(item.mapError(other), other);
      } finally {
        await host.close();
      }
    });
  });
});
