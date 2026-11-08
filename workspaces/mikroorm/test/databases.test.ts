import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Field } from '@leyyo/core';
import type { OrmMetricFactory } from '@leyyo/orm';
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
import { SqlSqlite } from '@leyyo/sql-sqlite';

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

/** A metric factory that records what was counted. */
const recorder = (): { factory: OrmMetricFactory; counted: string[] } => {
  const counted: string[] = [];
  return {
    counted,
    factory: {
      createCounter: (c) => ({
        inc: (labels) =>
          counted.push(
            `${c.name} ${Object.entries(labels)
              .map(([k, v]) => `${k}=${v}`)
              .join(',')}`,
          ),
      }),
      createHistogram: () => ({ observe: () => undefined }),
    },
  };
};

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
    const { factory, counted } = recorder();
    ormMikroormMetrics.attach(factory);
    const folder = mkdtempSync(join(tmpdir(), 'orm-mikroorm-'));
    const file = join(folder, 'notes.db');
    const database = SqlSqlite.create().configure({ file }).attach();
    await database.connect();
    try {
      const item = await roundTrip('sqlite', { file }, 'DROP TABLE IF EXISTS orm_mikroorm_db_note');
      expect(item.isOwned).toBe(false);
      await expect(database.ping()).resolves.toBeUndefined();
    } finally {
      await database.close();
      rmSync(folder, { recursive: true, force: true });
    }
    expect(counted).toEqual(
      expect.arrayContaining([
        'mikroorm_queries_total connection=main,statement=insert,result=ok',
        'mikroorm_queries_total connection=main,statement=select,result=ok',
      ]),
    );
  });
});

const env = process.env;

/** The options of a SQL server from the `{prefix}_*` keys of its driver's config. */
const server = (prefix: string): object => ({
  host: env[`${prefix}_HOST`] ?? '',
  port: Number(env[`${prefix}_PORT`]),
  database: env[`${prefix}_DATABASE`] ?? '',
  user: env[`${prefix}_USER`] ?? '',
  password: env[`${prefix}_PASSWORD`],
});

describe.skipIf(env['SQL_MYSQL_HOST'] === undefined)('[3.2] MySQL server', () => {
  it('[3.2.1] runs on a pool of the leyyo driver', async () => {
    const item = await roundTrip(
      'mysql',
      server('SQL_MYSQL'),
      'DROP TABLE IF EXISTS orm_mikroorm_db_note',
    );
    expect(item.isOwned).toBe(true);
  });
});

describe.skipIf(env['SQL_MSSQL_HOST'] === undefined)('[3.3] SQL Server', () => {
  it('[3.3.1] opens a pool of its own from the driver settings', async () => {
    const item = await roundTrip(
      'mssql',
      server('SQL_MSSQL'),
      "IF OBJECT_ID('orm_mikroorm_db_note') IS NOT NULL DROP TABLE orm_mikroorm_db_note",
    );
    expect(item.isOwned).toBe(true);
  });
});
