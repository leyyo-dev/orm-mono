import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import {
  MikroormEntity,
  mikroorm,
  mikroorms,
  OrmMikroorm,
  OrmMikroormHost,
  ormMikroormMetrics,
  PrimaryKey,
  type OrmMikroormType,
} from '@leyyo/orm-mikroorm';
import { sqls } from '@leyyo/sql';
import * as leyyoSql from '@leyyo/sql';
import { ormErrorMapper } from '@leyyo/orm';

import { SqlSqlite } from '@leyyo/sql-sqlite';
import { infraReset, metricsRecorder, serverOf } from '../../../test/support.ts';

@MikroormEntity('orm_mikroorm_db_note')
class OrmMikroormDbNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  title!: string;
  @Field("'open' | 'done'")
  state!: 'open' | 'done';
  @Field('boolean')
  isPinned!: boolean;
  @Field('List<leyyo.core.PlainText>')
  tags!: string[];
}

afterEach(() => {
  mikroorms.$testReset();
  sqls.$testReset();
  ormMikroormMetrics.$testReset();
  infraReset();
});

/** Starts an instance, makes the table, writes and reads a note, drops the table. */
async function roundTrip(
  type: OrmMikroormType,
  options: object,
  drop: string,
): Promise<OrmMikroorm> {
  const item = OrmMikroorm.create()
    .configure(type, options as never)
    .entities(OrmMikroormDbNote)
    .attach();
  const host = new OrmMikroormHost();
  await host.resolve();
  try {
    await item.ping();
    const connection = item.fork().getConnection();
    await connection.execute(drop);
    await connection.execute(await item.native.schema.getCreateSchemaSQL({ wrap: false }));
    const em = item.fork();
    const note = em.create(OrmMikroormDbNote, {
      title: 'Every column',
      state: 'open',
      isPinned: true,
      tags: ['a', 'b'],
    });
    await em.flush();
    const found = await item.fork().findOneOrFail(OrmMikroormDbNote, note.id);
    testMatch.like(found, {
      title: 'Every column',
      state: 'open',
      isPinned: true,
      tags: ['a', 'b'],
    });
    await connection.execute(drop);
  } finally {
    await host.close();
  }
  return item;
}

describe('SQLite', () => {
  test('[orm-t82] runs on the node:sqlite database of the leyyo driver, shared, and measures the queries', async () => {
    const recorder = metricsRecorder();
    const file = vitestKit.tempFolder({}).pathOf('notes.db');
    const database = SqlSqlite.create().configure({ file }).attach();
    await database.connect();
    try {
      const item = await roundTrip('sqlite', { file }, 'DROP TABLE IF EXISTS orm_mikroorm_db_note');
      assert.equal(item.isOwned, false);
      await assert.doesNotReject(database.ping());
    } finally {
      await database.close();
    }
    testMatch.same(
      recorder.counted(),
      testMatch.someOf([
        'mikroorm_queries_total connection=main,statement=insert,result=ok',
        'mikroorm_queries_total connection=main,statement=select,result=ok',
      ]),
    );
  });

  test('[orm-t83] a second resolve while one runs opens one connection; a close during it closes that one', async () => {
    const connect = vi.spyOn(SqlSqlite.prototype, 'connect');
    const close = vi.spyOn(SqlSqlite.prototype, 'close');
    try {
      const item = OrmMikroorm.create()
        .configure('sqlite', { file: vitestKit.tempFolder({}).pathOf('once.db') })
        .entities(OrmMikroormDbNote)
        .attach();
      await Promise.all([item.resolve(), item.resolve(), item.close()]);
      assert.equal(connect.mock.calls.length, 1);
      assert.equal(close.mock.calls.length, 1);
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
  test('[orm-t84] runs on a pool of the leyyo driver', async () => {
    const item = await roundTrip(
      'mysql',
      serverOf('SQL_MYSQL'),
      'DROP TABLE IF EXISTS orm_mikroorm_db_note',
    );
    assert.equal(item.isOwned, true);
  });
});

describe.skipIf(testTool.envOf('SQL_MSSQL')['host'] === undefined)('SQL Server', () => {
  test('[orm-t85] opens a pool of its own from the driver settings', async () => {
    const item = await roundTrip(
      'mssql',
      serverOf('SQL_MSSQL'),
      "IF OBJECT_ID('orm_mikroorm_db_note') IS NOT NULL DROP TABLE orm_mikroorm_db_note",
    );
    assert.equal(item.isOwned, true);
  });

  test("[orm-t222] measures the queries of its own pool through MikroORM's logger, which still logs them", async () => {
    const recorder = metricsRecorder();
    const logged: string[] = [];
    const item = OrmMikroorm.create()
      .configure('mssql', serverOf('SQL_MSSQL') as never)
      .entities(OrmMikroormDbNote)
      .native({
        loggerFactory: (options) => {
          const logger = mikroorm.DefaultLogger.create(options);
          const logQuery = logger.logQuery.bind(logger);
          logger.logQuery = (context) => {
            logged.push(context.query);
            logQuery(context);
          };
          return logger;
        },
      })
      .attach();
    const host = new OrmMikroormHost();
    await host.resolve();
    try {
      const connection = item.fork().getConnection();
      await connection.execute('SELECT 1 AS one');
      await assert.rejects(connection.execute('SELECT * FROM orm_mikroorm_no_such_table'));
    } finally {
      await host.close();
    }
    testMatch.same(
      recorder.counted(),
      testMatch.someOf([
        'mikroorm_queries_total connection=main,statement=select,result=ok',
        'mikroorm_queries_total connection=main,statement=select,result=error',
      ]),
    );
    assert.ok(logged.includes('SELECT 1 AS one'));
  });
});

describe('database errors', () => {
  test('[orm-t86] a taken key maps to the duplicate class of @leyyo/sql, not the MikroORM exception', async () => {
    const duplicate = ormErrorMapper.sqlClassesOf(leyyoSql).duplicate;
    const item = OrmMikroorm.create()
      .configure('sqlite', { file: vitestKit.tempFolder({}).pathOf('keys.db') })
      .entities(OrmMikroormDbNote)
      .attach();
    const host = new OrmMikroormHost();
    await host.resolve();
    try {
      const connection = item.native.em.getConnection();
      await connection.execute('CREATE TABLE orm_mikroorm_key (id INTEGER PRIMARY KEY)');
      await connection.execute('INSERT INTO orm_mikroorm_key (id) VALUES (1)');
      const error: unknown = await connection
        .execute('INSERT INTO orm_mikroorm_key (id) VALUES (1)')
        .catch((e: unknown) => e);
      // The classes of the mapper are typed by their `from` only; they are classes all the same.
      assert.ok(
        item.mapError(error) instanceof
          (duplicate as unknown as abstract new (...args: never[]) => object),
      );
      // The message has the params of its class, no placeholder left.
      const { message } = item.mapError(error) as Error;
      assert.ok(!message.includes('{{'), message);
    } finally {
      await host.close();
    }
  });
});
