import { afterEach, describe, expect, it } from 'vitest';
import { Field } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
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
import * as leyyoSql from '@leyyo/sql';
import { ormErrorMapper } from '@leyyo/orm';

import { serverOf } from '../../../test/support.ts';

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
    await roundTrip('sqlite', { file: vitestKit.tempFolder({}).pathOf('notes.db') });
  });
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('[3.3] MySQL server', () => {
  it('[3.3.1] writes and reads every kind of column', async () => {
    expect.hasAssertions();
    await roundTrip('mysql', serverOf('SQL_MYSQL'));
  });
});

describe.skipIf(testTool.envOf('SQL_MSSQL')['host'] === undefined)('[3.4] SQL Server', () => {
  it('[3.4.1] writes and reads every kind of column', async () => {
    expect.hasAssertions();
    await roundTrip('mssql', serverOf('SQL_MSSQL'));
  });
});

describe.skipIf(testTool.envOf('SQL_ORACLE')['host'] === undefined)('[3.5] Oracle server', () => {
  it('[3.5.1] writes and reads every kind of column', async () => {
    expect.hasAssertions();
    await roundTrip('oracle', serverOf('SQL_ORACLE'));
  });
});

describe('[3.6] database errors', () => {
  it('[3.6.1] a taken key maps to the duplicate class of @leyyo/sql, not QueryFailedError', async () => {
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
      expect(item.mapError(error)).toBeInstanceOf(duplicate);
    } finally {
      await host.close();
    }
  });
});
