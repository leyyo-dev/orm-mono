import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import {
  drizzle,
  drizzles,
  DrizzleTable,
  drizzleTables,
  Index,
  OrmDrizzle,
  OrmDrizzleHost,
  PrimaryKey,
  type OrmDrizzleType,
} from '@leyyo/orm-drizzle';
import { sqls } from '@leyyo/sql';
import { MaxLength } from '@leyyo/rule-validator';
import { SqlSqlite } from '@leyyo/sql-sqlite';
import { serverOf } from '../../../test/support.ts';

@DrizzleTable('orm_drizzle_task')
@Index({ fields: ['state', 'title'] })
class OrmDrizzleTask {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
  @Field('leyyo.core.PlainText')
  @MaxLength(80)
  @Index({ isUnique: true })
  title!: string;
  @Field("'open' | 'done'")
  state!: 'open' | 'done';
  @Field('boolean')
  isPinned!: boolean;
  @Field('date')
  dueAt!: Date;
  @Field('List<leyyo.core.PlainText>')
  tags!: string[];
  @Field('leyyo.core.PlainText | null')
  note!: string | null;
}

class Plain {
  @Field('leyyo.core.PlainText')
  name!: string;
}

afterEach(() => {
  drizzles.$testReset();
  sqls.$testReset();
});

/** The columns of the tests' table, as SQL of each database. */
const DDL: Readonly<Record<OrmDrizzleType, string>> = {
  postgres:
    'CREATE TABLE orm_drizzle_task (id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, title VARCHAR(80) NOT NULL, state TEXT NOT NULL, is_pinned BOOLEAN NOT NULL, due_at TIMESTAMPTZ(3) NOT NULL, tags JSONB NOT NULL, note TEXT)',
  mysql:
    "CREATE TABLE orm_drizzle_task (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(80) NOT NULL, state ENUM('open','done') NOT NULL, is_pinned BOOLEAN NOT NULL, due_at DATETIME(3) NOT NULL, tags JSON NOT NULL, note TEXT)",
  sqlite:
    'CREATE TABLE orm_drizzle_task (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, state TEXT NOT NULL, is_pinned INTEGER NOT NULL, due_at INTEGER NOT NULL, tags TEXT NOT NULL, note TEXT)',
};

/** Makes the table, writes and reads a task through the table built from `@Field`, drops it. */
async function roundTrip(type: OrmDrizzleType, options: object): Promise<void> {
  const tasks = drizzleTables.of(OrmDrizzleTask, type);
  const item = OrmDrizzle.create()
    .configure(type, options as never)
    .schema({ tasks })
    .listings({ tasks: { lookup: { name: 'title' }, idType: 'number' } })
    .attach();
  const host = new OrmDrizzleHost();
  await host.resolve();
  const db = item.native as unknown as {
    run(sql: unknown): Promise<unknown>;
    execute(sql: unknown): Promise<unknown>;
    insert(t: unknown): { values(v: object): Promise<unknown> };
    select(): { from(t: unknown): Promise<Record<string, unknown>[]> };
  };
  // SQLite's database runs statements with `run`, the others with `execute`.
  const exec = (sql: string): Promise<unknown> =>
    type === 'sqlite' ? db.run(drizzle.sql.raw(sql)) : db.execute(drizzle.sql.raw(sql));
  try {
    await exec('DROP TABLE IF EXISTS orm_drizzle_task');
    await exec(DDL[type]);
    const dueAt = new Date('2026-11-08T10:20:30.000Z');
    await db.insert(tasks).values({
      title: 'Built from @Field',
      state: 'open',
      isPinned: true,
      dueAt,
      tags: ['a'],
      note: null,
    });
    const [task] = await db.select().from(tasks);
    testMatch.like(task, {
      title: 'Built from @Field',
      state: 'open',
      isPinned: true,
      tags: ['a'],
      note: null,
    });
    assert.equal((task?.['dueAt'] as Date).getTime(), dueAt.getTime());
    testMatch.same(
      (await item.lookups('tasks')).items.map((p) => p.name),
      ['Built from @Field'],
    );
    await exec('DROP TABLE orm_drizzle_task');
  } finally {
    await host.close();
  }
}

describe('tables from @Field', () => {
  test('[orm-t78] are built for each type, once per type', () => {
    assert.equal(
      drizzleTables.of(OrmDrizzleTask, 'mysql'),
      drizzleTables.of(OrmDrizzleTask, 'mysql'),
    );
    assert.notEqual(drizzleTables.of(OrmDrizzleTask, 'mysql'), drizzleTables.of(OrmDrizzleTask));
    assert.equal(
      testTool.codeOf(() => drizzleTables.of(Plain)),
      'leyyo.orm.drizzle.not-a-table',
    );
  });

  test('[orm-t79] run on SQLite through the proxy over the leyyo driver, shared', async () => {
    const file = vitestKit.tempFolder({}).pathOf('tasks.db');
    const database = SqlSqlite.create().configure({ file }).attach();
    await database.connect();
    try {
      await roundTrip('sqlite', { file });
      await assert.doesNotReject(database.ping());
    } finally {
      await database.close();
    }
  });
});

describe.skipIf(testTool.envOf('SQL_POSTGRES')['host'] === undefined)('PostgreSQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-drizzle',
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    kind: 'container',
  });
  test('[orm-t80] runs a table built from @Field', async () => {
    await roundTrip('postgres', serverOf('SQL_POSTGRES'));
  });
});

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)('MySQL server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/orm-drizzle',
    target: 'MySQL 8.4 (mysql:8.4)',
    kind: 'container',
  });
  test('[orm-t81] runs a table built from @Field on the leyyo driver pool', async () => {
    await roundTrip('mysql', serverOf('SQL_MYSQL'));
  });
});
