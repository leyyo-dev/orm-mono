import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { symlinkSync } from 'node:fs';
import { relative } from 'node:path';
import { Field } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import { sqls } from '@leyyo/sql';
import { sqliteFiles, SqlSqlite } from '@leyyo/sql-sqlite';
import { OrmSequelize, PrimaryKey, SequelizeModel, sequelizes } from '@leyyo/orm-sequelize';

@SequelizeModel('orm_sequelize_second_note')
class OrmSequelizeSecondNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

/** An instance on the file, not opened. */
function attach(name: string, options: { file: string; isReadOnly?: boolean }): OrmSequelize {
  return OrmSequelize.create(name)
    .configure('sqlite', options)
    .models(OrmSequelizeSecondNote)
    .attach();
}

const refused = (owner: string, other: string): ((e: unknown) => boolean) =>
  testMatch.error({ code: 'leyyo.sql.sqlite.second-library', params: { owner, other } });

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(sequelizes.list().map((i) => i.close()));
  await Promise.all(sqls.list().map((i) => i.close()));
  sequelizes.$testReset();
  sqls.$testReset();
  sqliteFiles.$testReset();
});

describe('two copies of SQLite on one file', () => {
  test('[orm-t254] an instance on the file of a SqlSqlite, or of a library with another copy, is refused when it opens, and a SqlSqlite on its file too; a closed one, a file of its own, memory and a second instance are not', async () => {
    const folder = vitestKit.tempFolder({});
    const file = folder.pathOf('app.db');
    const orm = 'the Sequelize instance main';
    const sql = 'the SQL connection main';

    // Attached before the instance, and not open: it opens on its first statement.
    const db = SqlSqlite.create().configure({ file }).attach();
    const item = attach('main', { file });
    await assert.rejects(item.resolve(), refused(orm, sql));
    await db.connect();
    symlinkSync(file, folder.pathOf('link.db'));
    for (const [index, path] of [
      relative(process.cwd(), file),
      folder.pathOf('link.db'),
    ].entries()) {
      const name = `path-${String(index)}`;
      await assert.rejects(
        attach(name, { file: path }).resolve(),
        refused(`the Sequelize instance ${name}`, sql),
      );
    }
    await attach('own', { file: folder.pathOf('own.db') }).resolve();
    await attach('memory', { file: ':memory:' }).resolve();
    await db.close();
    sqls.$testReset();

    // The instance first; a second one runs on the same copy of SQLite.
    await item.resolve();
    await attach('second', { file }).resolve();
    const late = SqlSqlite.create().configure({ file }).attach();
    await assert.rejects(late.connect(), refused(sql, orm));
    const other = { owner: 'another', library: 'another', copy: 'another', isReadOnly: true };
    assert.throws(() => sqliteFiles.hold({ ...other, file }), refused('another', orm));
    await item.close();
    await assert.rejects(late.connect(), refused(sql, 'the Sequelize instance second'));
    await sequelizes.get('second').close();
    await late.connect();
    await late.execute('CREATE TABLE notes (id INTEGER PRIMARY KEY)');
    await late.close();
    sqls.$testReset();

    // Two that only read the file go with a reason.
    vi.stubEnv('DEPLOY_ENV', 'production');
    const reader = SqlSqlite.create().configure({ file, isReadOnly: true }).attach();
    const reading = attach('reading', { file, isReadOnly: true });
    await assert.rejects(
      reading.resolve(),
      testMatch.error({ code: 'leyyo.sql.sqlite.second-library-refused' }),
    );
    await reader.close();
    sqls.$testReset();
    const secondLibrary = { reason: 'the file is never written' };
    SqlSqlite.create().configure({ file, isReadOnly: true, secondLibrary }).attach();
    await reading.resolve();
  });
});
