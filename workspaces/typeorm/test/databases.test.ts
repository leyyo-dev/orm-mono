import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Field } from '@leyyo/core';
import {
  OrmTypeorm,
  OrmTypeormHost,
  PrimaryKey,
  TypeormEntity,
  typeormSchemas,
  typeorms,
  type OrmTypeormType,
} from '@leyyo/orm-typeorm';
import { MaxLength } from '@leyyo/rule-validator';

class Meta {
  @Field('text') source!: string;
}

@TypeormEntity('orm_typeorm_db_note')
class OrmTypeormDbNote {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(80) title!: string;
  @Field('text | null') body!: string | null;
  @Field("'open' | 'done'") state!: 'open' | 'done';
  @Field('boolean') isPinned!: boolean;
  @Field('number') score!: number;
  @Field('bigint') views!: bigint;
  @Field('date') at!: Date;
  @Field('List<text>') tags!: string[];
  @Field(Meta) meta!: Meta;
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
    expect(found).toMatchObject({
      title: 'Every column',
      body: null,
      state: 'open',
      isPinned: true,
      score: 1.5,
      views: 12345678901n,
      tags: ['a', 'b'],
      meta: { source: 'test' },
    });
    expect(found.at.getTime()).toBe(at.getTime());
  } finally {
    const runner = item.native.createQueryRunner();
    await runner.dropTable('orm_typeorm_db_note', true);
    await runner.release();
    await host.close();
  }
}

describe('[3.1] column types', () => {
  it('[3.1.1] are written for each database', () => {
    const column = (type: OrmTypeormType, name: string): unknown => {
      const columns: Readonly<Record<string, unknown>> = typeormSchemas.options(
        OrmTypeormDbNote,
        type,
      ).columns;
      return columns[name];
    };
    expect(column('postgres', 'tags')).toMatchObject({ type: 'text', array: true });
    expect(column('mysql', 'tags')).toMatchObject({ type: 'json' });
    expect(column('mssql', 'body')).toMatchObject({ type: 'nvarchar', length: 'MAX' });
    expect(column('oracle', 'isPinned')).toMatchObject({ type: 'number', precision: 1 });
    expect(column('sqlite', 'state')).toMatchObject({
      type: 'simple-enum',
      enum: ['open', 'done'],
    });
    expect(typeormSchemas.of(OrmTypeormDbNote, 'mysql')).not.toBe(
      typeormSchemas.of(OrmTypeormDbNote),
    );
  });
});

describe('[3.2] SQLite', () => {
  it('[3.2.1] runs on better-sqlite3 with every kind of column', async () => {
    expect.hasAssertions();
    const folder = mkdtempSync(join(tmpdir(), 'orm-typeorm-'));
    try {
      await roundTrip('sqlite', { file: join(folder, 'notes.db') });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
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

describe.skipIf(env['SQL_MYSQL_HOST'] === undefined)('[3.3] MySQL server', () => {
  it('[3.3.1] writes and reads every kind of column', async () => {
    expect.hasAssertions();
    await roundTrip('mysql', server('SQL_MYSQL'));
  });
});

describe.skipIf(env['SQL_MSSQL_HOST'] === undefined)('[3.4] SQL Server', () => {
  it('[3.4.1] writes and reads every kind of column', async () => {
    expect.hasAssertions();
    await roundTrip('mssql', server('SQL_MSSQL'));
  });
});

describe.skipIf(env['SQL_ORACLE_HOST'] === undefined)('[3.5] Oracle server', () => {
  it('[3.5.1] writes and reads every kind of column', async () => {
    expect.hasAssertions();
    await roundTrip('oracle', server('SQL_ORACLE'));
  });
});
