import { afterEach, describe, expect, it } from 'vitest';
import { Field } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import {
  MikroormEntity,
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
import { metricsRecorder, serverOf } from '../../../test/support.ts';

@MikroormEntity('orm_mikroorm_db_note')
class OrmMikroormDbNote {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') title!: string;
  @Field("'open' | 'done'") state!: 'open' | 'done';
  @Field('boolean') isPinned!: boolean;
  @Field('List<text>') tags!: string[];
}

afterEach(() => {
  mikroorms.$testReset();
  sqls.$testReset();
  ormMikroormMetrics.$testReset();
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
    expect(found).toMatchObject({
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

describe('[3.1] SQLite', () => {
  it('[3.1.1] runs on the node:sqlite database of the leyyo driver, shared, and measures the queries', async () => {
    const { factory, counted } = metricsRecorder();
    ormMikroormMetrics.attach(factory);
    const file = vitestKit.tempFolder({}).pathOf('notes.db');
    const database = SqlSqlite.create().configure({ file }).attach();
    await database.connect();
    try {
      const item = await roundTrip('sqlite', { file }, 'DROP TABLE IF EXISTS orm_mikroorm_db_note');
      expect(item.isOwned).toBe(false);
      await expect(database.ping()).resolves.toBeUndefined();
    } finally {
      await database.close();
    }
    expect(counted).toEqual(
      expect.arrayContaining([
        'mikroorm_queries_total connection=main,statement=insert,result=ok',
        'mikroorm_queries_total connection=main,statement=select,result=ok',
      ]),
    );
  });
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('[3.2] MySQL server', () => {
  it('[3.2.1] runs on a pool of the leyyo driver', async () => {
    const item = await roundTrip(
      'mysql',
      serverOf('SQL_MYSQL'),
      'DROP TABLE IF EXISTS orm_mikroorm_db_note',
    );
    expect(item.isOwned).toBe(true);
  });
});

describe.skipIf(testTool.envOf('SQL_MSSQL')['host'] === undefined)('[3.3] SQL Server', () => {
  it('[3.3.1] opens a pool of its own from the driver settings', async () => {
    const item = await roundTrip(
      'mssql',
      serverOf('SQL_MSSQL'),
      "IF OBJECT_ID('orm_mikroorm_db_note') IS NOT NULL DROP TABLE orm_mikroorm_db_note",
    );
    expect(item.isOwned).toBe(true);
  });
});

describe('[3.4] database errors', () => {
  it('[3.4.1] a taken key maps to the duplicate class of @leyyo/sql, not the MikroORM exception', async () => {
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
      expect(item.mapError(error)).toBeInstanceOf(duplicate);
    } finally {
      await host.close();
    }
  });
});
