import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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
import { sqls, type SqlBase } from '@leyyo/sql';
import { SqlMysql } from '@leyyo/sql-mysql';
import { SqlPostgres } from '@leyyo/sql-postgres';
import { SqlSqlite } from '@leyyo/sql-sqlite';
import { infraReset, serverOf } from '../../../test/support.ts';

@MikroormEntity('orm_mikroorm_tx_note')
class OrmMikroormTxNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey()
  id!: number;
  @Field('leyyo.core.PlainText')
  title!: string;
}

afterEach(() => {
  mikroorms.$testReset();
  sqls.$testReset();
  ormMikroormMetrics.$testReset();
  infraReset();
});

const DROP = 'DROP TABLE IF EXISTS orm_mikroorm_tx_note';

/** The ids in the table, in order, read outside any transaction. */
async function idsOf(item: OrmMikroorm): Promise<number[]> {
  const notes = await item.fork().find(OrmMikroormTxNote, {}, { orderBy: { id: 'asc' } });
  return notes.map((i) => i.id);
}

/** Writes a note through MikroORM: a `flush`, which opens a transaction of its own. */
async function write(item: OrmMikroorm, id: number): Promise<void> {
  const em = item.fork();
  em.create(OrmMikroormTxNote, { id, title: 'mikroorm' });
  await em.flush();
}

/**
 * On the attached connection: a transaction of the connection covers the writes of MikroORM,
 * committed and rolled back with it, and a transaction of MikroORM inside it is a savepoint.
 */
async function joins(database: SqlBase, type: OrmMikroormType, options: object): Promise<number[]> {
  await database.connect();
  const item = OrmMikroorm.create()
    .configure(type, options as never)
    .entities(OrmMikroormTxNote)
    .attach();
  const host = new OrmMikroormHost();
  await host.resolve();
  try {
    assert.equal(item.isOwned, false);
    const connection = item.fork().getConnection();
    await connection.execute(DROP);
    await connection.execute(await item.native.schema.getCreateSchemaSQL({ wrap: false }));

    // Rolled back with it: neither the flush nor the plain statement stays.
    await assert.rejects(
      database.transaction(async () => {
        await write(item, 1);
        await item
          .fork()
          .getConnection()
          .execute("INSERT INTO orm_mikroorm_tx_note (id, title) VALUES (2, 'plain')");
        throw new RangeError('undo');
      }),
      RangeError,
    );
    testMatch.same(await idsOf(item), []);

    // Committed with it; a transaction of MikroORM that throws inside undoes only its own writes.
    await database.transaction(async () => {
      await write(item, 3);
      await assert.rejects(
        item.fork().transactional(async (em) => {
          em.create(OrmMikroormTxNote, { id: 4, title: 'inner' });
          await em.flush();
          throw new RangeError('inner');
        }),
        RangeError,
      );
      await write(item, 5);
    });
    testMatch.same(await idsOf(item), [3, 5]);

    // Outside one, a transaction of MikroORM is its own.
    await assert.rejects(
      item.fork().transactional(async (em) => {
        em.create(OrmMikroormTxNote, { id: 6, title: 'own' });
        await em.flush();
        throw new RangeError('own');
      }),
      RangeError,
    );
    await write(item, 7);
    const ids = await idsOf(item);
    await connection.execute(DROP);
    return ids;
  } finally {
    await host.close();
    await database.close();
  }
}

describe('MikroORM in a transaction of the leyyo connection', () => {
  test('[orm-t243] SQLite: its writes commit and roll back with the transaction; its own transaction inside is a savepoint', async () => {
    const file = vitestKit.tempFolder({}).pathOf('tx.db');
    const ids = await joins(SqlSqlite.create().configure({ file }).attach(), 'sqlite', { file });
    testMatch.same(ids, [3, 5, 7]);
  });

  test.skipIf(testTool.envOf('SQL_POSTGRES')['host'] === undefined)(
    '[orm-t244] PostgreSQL: its writes commit and roll back with the transaction; its own transaction inside is a savepoint',
    async () => {
      const options = serverOf('SQL_POSTGRES');
      const ids = await joins(
        SqlPostgres.create()
          .configure(options as never)
          .attach(),
        'postgres',
        options,
      );
      testMatch.same(ids, [3, 5, 7]);
    },
  );

  test.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)(
    '[orm-t245] MySQL: its writes commit and roll back with the transaction; its own transaction inside is a savepoint',
    async () => {
      const options = serverOf('SQL_MYSQL');
      const ids = await joins(
        SqlMysql.create()
          .configure(options as never)
          .attach(),
        'mysql',
        options,
      );
      testMatch.same(ids, [3, 5, 7]);
    },
  );
});
