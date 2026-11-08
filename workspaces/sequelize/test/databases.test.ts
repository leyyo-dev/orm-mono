import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Field } from '@leyyo/core';
import type { OrmMetricFactory } from '@leyyo/orm';
import {
  ormSequelizeMetrics,
  OrmSequelize,
  OrmSequelizeHost,
  PrimaryKey,
  SequelizeModel,
  sequelizes,
  type OrmSequelizeType,
} from '@leyyo/orm-sequelize';
import { MaxLength } from '@leyyo/rule-validator';

class Meta {
  @Field('text') source!: string;
}

@SequelizeModel('orm_sequelize_db_note')
class OrmSequelizeDbNote {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(80) title!: string;
  @Field('text | null') @MaxLength(200) body!: string | null;
  @Field("'open' | 'done'") state!: 'open' | 'done';
  @Field('boolean') isPinned!: boolean;
  @Field('number') score!: number;
  @Field('date') at!: Date;
  @Field(Meta) meta!: Meta;
}

afterEach(() => {
  sequelizes.$testReset();
  ormSequelizeMetrics.$testReset();
});

/** A metric factory that keeps the labels of every counted query. */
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
    expect(found).toMatchObject({
      title: 'Every column',
      body: null,
      state: 'open',
      isPinned: true,
      score: 1.5,
    });
    const meta = found?.['meta'];
    expect(typeof meta === 'string' ? JSON.parse(meta) : meta).toEqual({ source: 'test' });
    expect(new Date(found?.['at'] as string | Date).getTime()).toBe(at.getTime());
  } finally {
    await notes.drop();
    await host.close();
  }
}

/** Runs a function with the options of a SQLite file in a folder of its own. */
async function withSqlite(fn: (options: object) => Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'orm-sequelize-'));
  try {
    await fn({ file: join(folder, 'notes.db') });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe('[3.1] SQLite', () => {
  it('[3.1.1] runs on sqlite3 with every kind of column', async () => {
    expect.hasAssertions();
    await withSqlite((options) => roundTrip('sqlite', options));
  });

  it('[3.1.2] measures the queries by their first keyword, failed ones too', async () => {
    const { factory, counted } = recorder();
    ormSequelizeMetrics.attach(factory);
    await withSqlite(async (options) => {
      const item = OrmSequelize.create()
        .configure('sqlite', options as never)
        .models(OrmSequelizeDbNote)
        .attach();
      const host = new OrmSequelizeHost();
      await host.resolve();
      try {
        await item.native.query('SELECT 1');
        await expect(item.native.query('SELECT * FROM no_such_table')).rejects.toBeDefined();
      } finally {
        await host.close();
      }
    });
    expect(counted).toEqual(
      expect.arrayContaining([
        'sequelize_queries_total connection=main,statement=select,result=ok',
        'sequelize_queries_total connection=main,statement=select,result=error',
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
  it('[3.2.1] writes and reads every kind of column', async () => {
    expect.hasAssertions();
    await roundTrip('mysql', server('SQL_MYSQL'));
  });
});

describe.skipIf(env['SQL_MSSQL_HOST'] === undefined)('[3.3] SQL Server', () => {
  it('[3.3.1] writes and reads every kind of column', async () => {
    expect.hasAssertions();
    await roundTrip('mssql', server('SQL_MSSQL'));
  });
});

describe.skipIf(env['SQL_ORACLE_HOST'] === undefined)('[3.4] Oracle server', () => {
  it('[3.4.1] writes and reads every kind of column', async () => {
    expect.hasAssertions();
    await roundTrip('oracle', server('SQL_ORACLE'));
  });
});
