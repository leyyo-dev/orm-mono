import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Field, type DeveloperError } from '@leyyo/core';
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

@DrizzleTable('orm_drizzle_task')
@Index({ fields: ['state', 'title'] })
class OrmDrizzleTask {
  @Field('integer') @PrimaryKey({ generated: 'increment' }) id!: number;
  @Field('text') @MaxLength(80) @Index({ isUnique: true }) title!: string;
  @Field("'open' | 'done'") state!: 'open' | 'done';
  @Field('boolean') isPinned!: boolean;
  @Field('date') dueAt!: Date;
  @Field('List<text>') tags!: string[];
  @Field('text | null') note!: string | null;
}

class Plain {
  @Field('text') name!: string;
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
    .listings({ tasks: { pair: { name: 'title' }, idType: 'number' } })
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
    expect(task).toMatchObject({
      title: 'Built from @Field',
      state: 'open',
      isPinned: true,
      tags: ['a'],
      note: null,
    });
    expect((task?.['dueAt'] as Date).getTime()).toBe(dueAt.getTime());
    expect((await item.pairs('tasks')).items.map((p) => p.name)).toEqual(['Built from @Field']);
    await exec('DROP TABLE orm_drizzle_task');
  } finally {
    await host.close();
  }
}

describe('[3.1] tables from @Field', () => {
  it('[3.1.1] are built for each type, once per type', () => {
    expect(drizzleTables.of(OrmDrizzleTask, 'mysql')).toBe(
      drizzleTables.of(OrmDrizzleTask, 'mysql'),
    );
    expect(drizzleTables.of(OrmDrizzleTask, 'mysql')).not.toBe(drizzleTables.of(OrmDrizzleTask));
    let code: string | undefined;
    try {
      drizzleTables.of(Plain);
    } catch (e) {
      code = (e as DeveloperError).code;
    }
    expect(code).toBe('leyyo.orm.drizzle.not-a-table');
  });

  it('[3.1.2] run on SQLite through the proxy over the leyyo driver, shared', async () => {
    expect.hasAssertions();
    const folder = mkdtempSync(join(tmpdir(), 'orm-drizzle-'));
    const file = join(folder, 'tasks.db');
    const database = SqlSqlite.create().configure({ file }).attach();
    await database.connect();
    try {
      await roundTrip('sqlite', { file });
      await expect(database.ping()).resolves.toBeUndefined();
    } finally {
      await database.close();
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

describe.skipIf(env['SQL_POSTGRES_HOST'] === undefined)('[3.2] PostgreSQL server', () => {
  it('[3.2.1] runs a table built from @Field', async () => {
    expect.hasAssertions();
    await roundTrip('postgres', server('SQL_POSTGRES'));
  });
});

describe.skipIf(env['SQL_MYSQL_HOST'] === undefined)('[3.3] MySQL server', () => {
  it('[3.3.1] runs a table built from @Field on the leyyo driver pool', async () => {
    expect.hasAssertions();
    await roundTrip('mysql', server('SQL_MYSQL'));
  });
});
