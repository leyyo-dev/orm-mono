import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { drizzle, drizzles, mysql, OrmDrizzle, OrmDrizzleHost, pg } from '@leyyo/orm-drizzle';
import { SqlDeadlockError, SqlRaisedError, sqls, Transactional } from '@leyyo/sql';
import { SqlMysql, type SqlMysqlOptions } from '@leyyo/sql-mysql';
import { SqlPostgres, type SqlPostgresOptions } from '@leyyo/sql-postgres';
import { vitestKit } from '@leyyo/test/vitest';
import { serverOf } from '../../../test/support.ts';

afterEach(() => {
  drizzles.$testReset();
  sqls.$testReset();
});

const pgNotes = pg.pgTable('orm_drizzle_tx_note', {
  id: pg.integer().primaryKey(),
  title: pg.text().notNull(),
});

const mysqlNotes = mysql.mysqlTable('orm_drizzle_tx_note', {
  id: mysql.int().primaryKey(),
  title: mysql.varchar({ length: 64 }).notNull(),
});

/** A gate a test opens to let a waiting transaction go on. */
function gateOf(): { readonly opened: Promise<void>; open(): void } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

// Run against real servers when SQL_POSTGRES_HOST / SQL_MYSQL_HOST are set; skipped otherwise.
describe.skipIf(testTool.envOf('SQL_POSTGRES')['host'] === undefined)(
  'PostgreSQL in a transaction of the leyyo connection',
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/orm-drizzle',
      target: 'PostgreSQL 16 (postgres:16-alpine)',
      kind: 'container',
    });
    /** The attached connection `main` and a Drizzle instance sharing it, with an empty table. */
    async function shared(): Promise<{
      database: SqlPostgres;
      item: OrmDrizzle<{ notes: typeof pgNotes }>;
    }> {
      const options = serverOf('SQL_POSTGRES') as SqlPostgresOptions;
      const database = SqlPostgres.create().configure(options).attach();
      await database.connect();
      const item = OrmDrizzle.create()
        .configure('postgres', options)
        .schema({ notes: pgNotes })
        .attach();
      await new OrmDrizzleHost().resolve();
      assert.equal(item.isOwned, false);
      await database.execute(
        'CREATE TABLE IF NOT EXISTS orm_drizzle_tx_note (id INTEGER PRIMARY KEY, title TEXT NOT NULL)',
      );
      await database.execute('DELETE FROM orm_drizzle_tx_note');
      return { database, item };
    }

    test('[orm-t267] a shared connection nothing used yet is opened with the instance, so its first query runs', async () => {
      const options = serverOf('SQL_POSTGRES') as SqlPostgresOptions;
      const database = SqlPostgres.create().configure(options).attach();
      const item = OrmDrizzle.create()
        .configure('postgres', options)
        .schema({ notes: pgNotes })
        .attach();
      await new OrmDrizzleHost().resolve();
      try {
        assert.equal(item.isOwned, false);
        assert.equal(item.database, database);
        await assert.doesNotReject(item.native.execute(drizzle.sql`SELECT 1`));
        assert.equal(database.isConnected, true);
      } finally {
        await database.close();
      }
    });

    test('[orm-t268] a connection with eager: true is still shared: a rolled back transaction leaves no row of Drizzle', async () => {
      const options = serverOf('SQL_POSTGRES') as SqlPostgresOptions;
      const database = SqlPostgres.create()
        .configure({ ...options, eager: true })
        .attach();
      await database.connect();
      const item = OrmDrizzle.create()
        .configure('postgres', options)
        .schema({ notes: pgNotes })
        .attach();
      await new OrmDrizzleHost().resolve();
      try {
        await database.execute(
          'CREATE TABLE IF NOT EXISTS orm_drizzle_tx_note (id INTEGER PRIMARY KEY, title TEXT NOT NULL)',
        );
        await database.execute('DELETE FROM orm_drizzle_tx_note');
        await testTool.rejectionOf(
          database.transaction(async () => {
            await item.native.insert(pgNotes).values({ id: 1, title: 'leyyo' });
            throw new SqlRaisedError('stop');
          }),
        );
        const { rows } = await database.execute('SELECT id FROM orm_drizzle_tx_note');
        assert.equal(rows.length, 0);
      } finally {
        await new OrmDrizzleHost().close();
        await database.close();
      }
    });

    test('[orm-t229] a method with @Transactional covers the writes of Drizzle: committed with it, rolled back with it', async () => {
      const { database, item } = await shared();
      // A reference kept from outside the transaction follows it too.
      const db = item.native;
      const gate = gateOf();
      class Notes {
        @Transactional()
        async write(id: number, shouldFail: boolean): Promise<void> {
          await database.execute('INSERT INTO orm_drizzle_tx_note (id, title) VALUES ($1, $2)', [
            id,
            'leyyo',
          ]);
          await db.insert(pgNotes).values({ id: id + 1, title: 'drizzle' });
          // Drizzle reads its own write and the connection's, inside the transaction; so does
          // its relational query, and the instance read again.
          testMatch.same(
            (await db.select().from(pgNotes).orderBy(pgNotes.id)).map((r) => r.id).slice(-2),
            [id, id + 1],
          );
          assert.equal(
            (await item.native.query.notes.findFirst({ where: drizzle.eq(pgNotes.id, id + 1) }))
              ?.title,
            'drizzle',
          );
          if (shouldFail) {
            await gate.opened;
            throw new SqlRaisedError('stop');
          }
        }
      }
      try {
        await new Notes().write(1, false);
        const failing = new Notes().write(3, true);
        // Another call meanwhile runs on the pool: it sees nothing of the open transaction, and
        // its own write stays when that one is rolled back.
        await db.insert(pgNotes).values({ id: 9, title: 'other' });
        testMatch.same(
          (await db.select().from(pgNotes).orderBy(pgNotes.id)).map((r) => r.id),
          [1, 2, 9],
        );
        gate.open();
        await assert.rejects(failing, SqlRaisedError);
        testMatch.same(
          (await db.select().from(pgNotes).orderBy(pgNotes.id)).map((r) => r.id),
          [1, 2, 9],
        );
      } finally {
        await database.execute('DROP TABLE IF EXISTS orm_drizzle_tx_note');
        await database.close();
      }
    });

    test('[orm-t230] a Drizzle transaction inside it is a savepoint: a throw or tx.rollback() undoes only its own writes', async () => {
      const { database, item } = await shared();
      const db = item.native;
      try {
        await database.transaction(async () => {
          await db.insert(pgNotes).values({ id: 1, title: 'outer' });
          await assert.rejects(
            db.transaction(async (tx) => {
              await tx.insert(pgNotes).values({ id: 2, title: 'thrown' });
              // A failed statement aborts only the savepoint, not the transaction.
              await tx.insert(pgNotes).values({ id: 1, title: 'taken' });
            }),
          );
          await assert.rejects(
            db.transaction(async (tx) => {
              await tx.insert(pgNotes).values({ id: 3, title: 'rolled back' });
              tx.rollback();
            }),
            drizzle.TransactionRollbackError,
          );
          await db.transaction(async (tx) => {
            await tx.insert(pgNotes).values({ id: 4, title: 'kept' });
            // A transaction of the work's tx is a savepoint of the same transaction too.
            await tx.transaction(async (inner) => {
              await inner.insert(pgNotes).values({ id: 5, title: 'kept too' });
            });
          });
        });
        testMatch.same(
          (await db.select().from(pgNotes).orderBy(pgNotes.id)).map((r) => r.id),
          [1, 4, 5],
        );
        // A savepoint that passed goes with the transaction when that one is rolled back.
        await assert.rejects(
          database.transaction(async () => {
            await db.transaction(async (tx) => {
              await tx.insert(pgNotes).values({ id: 6, title: 'lost' });
            });
            throw new SqlRaisedError('stop');
          }),
          SqlRaisedError,
        );
        assert.equal(await db.$count(pgNotes), 3);
      } finally {
        await database.execute('DROP TABLE IF EXISTS orm_drizzle_tx_note');
        await database.close();
      }
    });

    test('[orm-t231] outside one, a Drizzle transaction is its own: it commits, rolls back and gives its client back', async () => {
      const { database, item } = await shared();
      const db = item.native;
      try {
        await db.transaction(async (tx) => {
          await tx.insert(pgNotes).values({ id: 1, title: 'kept' });
        });
        await assert.rejects(
          db.transaction(async (tx) => {
            await tx.insert(pgNotes).values({ id: 2, title: 'lost' });
            // A statement of the instance is another call on the pool: outside this transaction.
            assert.equal(await db.$count(pgNotes), 1);
            tx.rollback();
          }),
          drizzle.TransactionRollbackError,
        );
        assert.equal(await db.$count(pgNotes), 1);
        const pool = database.native;
        assert.equal(pool.idleCount, pool.totalCount);
      } finally {
        await database.execute('DROP TABLE IF EXISTS orm_drizzle_tx_note');
        await database.close();
      }
    });
  },
);

describe.skipIf(testTool.envOf('SQL_MYSQL')['host'] === undefined)(
  'MySQL in a transaction of the leyyo connection',
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/orm-drizzle',
      target: 'MySQL 8.4 (mysql:8.4)',
      kind: 'container',
    });
    /** The attached connection `main` and a Drizzle instance sharing it, with an empty table. */
    async function shared(): Promise<{
      database: SqlMysql;
      item: OrmDrizzle<{ notes: typeof mysqlNotes }, 'mysql'>;
    }> {
      const options = serverOf('SQL_MYSQL') as SqlMysqlOptions;
      const database = SqlMysql.create().configure(options).attach();
      await database.connect();
      const item = OrmDrizzle.create()
        .configure('mysql', options)
        .schema({ notes: mysqlNotes })
        .attach();
      await new OrmDrizzleHost().resolve();
      assert.equal(item.isOwned, false);
      await database.execute(
        'CREATE TABLE IF NOT EXISTS orm_drizzle_tx_note (id INT PRIMARY KEY, title VARCHAR(64) NOT NULL)',
      );
      await database.execute('DELETE FROM orm_drizzle_tx_note');
      return { database, item };
    }

    test('[orm-t232] a method with @Transactional covers the writes of Drizzle: committed with it, rolled back with it', async () => {
      const { database, item } = await shared();
      const db = item.native;
      const gate = gateOf();
      class Notes {
        @Transactional()
        async write(id: number, shouldFail: boolean): Promise<void> {
          await database.execute('INSERT INTO orm_drizzle_tx_note (id, title) VALUES (?, ?)', [
            id,
            'leyyo',
          ]);
          await db.insert(mysqlNotes).values({ id: id + 1, title: 'drizzle' });
          testMatch.same(
            (await db.select().from(mysqlNotes).orderBy(mysqlNotes.id)).map((r) => r.id).slice(-2),
            [id, id + 1],
          );
          assert.equal(
            (await item.native.query.notes.findFirst({ where: drizzle.eq(mysqlNotes.id, id + 1) }))
              ?.title,
            'drizzle',
          );
          // A raw statement (`execute` of the pool) and an iterator join it as well.
          const [counted] = await db.execute(
            drizzle.sql`SELECT COUNT(*) AS n FROM orm_drizzle_tx_note WHERE id = ${id + 1}`,
          );
          testMatch.like((counted as unknown as { n: number }[])[0], { n: 1 });
          const ids: number[] = [];
          for await (const row of db.select().from(mysqlNotes).orderBy(mysqlNotes.id).iterator()) {
            ids.push(row.id);
          }
          testMatch.same(ids.slice(-2), [id, id + 1]);
          if (shouldFail) {
            await gate.opened;
            throw new SqlRaisedError('stop');
          }
        }
      }
      try {
        await new Notes().write(1, false);
        const failing = new Notes().write(3, true);
        // Another call meanwhile runs on the pool, outside the open transaction.
        await db.insert(mysqlNotes).values({ id: 9, title: 'other' });
        testMatch.same(
          (await db.select().from(mysqlNotes).orderBy(mysqlNotes.id)).map((r) => r.id),
          [1, 2, 9],
        );
        gate.open();
        await assert.rejects(failing, SqlRaisedError);
        testMatch.same(
          (await db.select().from(mysqlNotes).orderBy(mysqlNotes.id)).map((r) => r.id),
          [1, 2, 9],
        );
      } finally {
        await database.execute('DROP TABLE IF EXISTS orm_drizzle_tx_note');
        await database.close();
      }
    });

    test('[orm-t233] a Drizzle transaction inside it is a savepoint, and outside one it is its own', async () => {
      const { database, item } = await shared();
      const db = item.native;
      try {
        await database.transaction(async () => {
          await db.insert(mysqlNotes).values({ id: 1, title: 'outer' });
          await assert.rejects(
            db.transaction(async (tx) => {
              await tx.insert(mysqlNotes).values({ id: 2, title: 'thrown' });
              await tx.insert(mysqlNotes).values({ id: 1, title: 'taken' });
            }),
          );
          await assert.rejects(
            db.transaction(async (tx) => {
              await tx.insert(mysqlNotes).values({ id: 3, title: 'rolled back' });
              tx.rollback();
            }),
            drizzle.TransactionRollbackError,
          );
          await db.transaction(async (tx) => {
            await tx.insert(mysqlNotes).values({ id: 4, title: 'kept' });
            await tx.transaction(async (inner) => {
              await inner.insert(mysqlNotes).values({ id: 5, title: 'kept too' });
            });
          });
        });
        testMatch.same(
          (await db.select().from(mysqlNotes).orderBy(mysqlNotes.id)).map((r) => r.id),
          [1, 4, 5],
        );
        // Outside a transaction of the connection Drizzle's own begins, commits and rolls back.
        await db.transaction(async (tx) => {
          await tx.insert(mysqlNotes).values({ id: 6, title: 'kept' });
        });
        await assert.rejects(
          db.transaction(async (tx) => {
            await tx.insert(mysqlNotes).values({ id: 7, title: 'lost' });
            tx.rollback();
          }),
          drizzle.TransactionRollbackError,
        );
        assert.equal(await db.$count(mysqlNotes), 4);
      } finally {
        await database.execute('DROP TABLE IF EXISTS orm_drizzle_tx_note');
        await database.close();
      }
    });

    test('[orm-t326] an iterator inside a transaction does not give its connection back: nobody else gets it before the end', async () => {
      const { database, item } = await shared();
      const db = item.native;
      const idOf = async (): Promise<unknown> => {
        const [rows] = await db.execute(drizzle.sql`SELECT CONNECTION_ID() AS id`);
        return (rows as unknown as { id: number }[])[0]?.id;
      };
      const read = gateOf();
      const looked = gateOf();
      try {
        await db.insert(mysqlNotes).values({ id: 1, title: 'a' });
        const work = database.transaction(async () => {
          const own = await idOf();
          for await (const row of db.select().from(mysqlNotes).iterator()) {
            assert.equal(row.id, 1);
          }
          read.open();
          await looked.opened;
          return own;
        });
        await read.opened;
        const others = await Promise.all([idOf(), idOf(), idOf()]);
        looked.open();
        assert.ok(!others.includes(await work));
      } finally {
        looked.open();
        await database.execute('DROP TABLE IF EXISTS orm_drizzle_tx_note');
        await database.close();
      }
    });

    // Older versions of the driver say nothing of deadlocks.
    test.skipIf(!('deadlockOf' in SqlMysql.prototype))(
      '[orm-t324] a deadlock Drizzle hears ends the transaction it joined: nothing after it is kept',
      async () => {
        const { database, item } = await shared();
        const db = item.native;
        try {
          await db.insert(mysqlNotes).values([
            { id: 1, title: 'a' },
            { id: 2, title: 'b' },
          ]);
          const touch = (id: number): Promise<unknown> =>
            db.update(mysqlNotes).set({ title: 'x' }).where(drizzle.eq(mysqlNotes.id, id));
          const held = gateOf();
          const other = gateOf();
          // The larger transaction: MySQL rolls the smaller one back.
          const winner = database.transaction(async () => {
            await db
              .insert(mysqlNotes)
              .values([11, 12, 13, 14].map((id) => ({ id, title: 'winner' })));
            await touch(2);
            held.open();
            await other.opened;
            await touch(1);
          });
          await held.opened;
          const loser = database.transaction(async () => {
            await touch(1);
            other.open();
            const isDeadlock = { cause: { errno: 1213 } };
            testMatch.like(await testTool.rejectionOf(touch(2)), isDeadlock);
            const later = await testTool.rejectionOf(
              db.insert(mysqlNotes).values({ id: 21, title: 'later' }),
            );
            testMatch.like(later, isDeadlock);
            assert.ok(
              (await testTool.rejectionOf(
                db.transaction((tx) => tx.insert(mysqlNotes).values({ id: 22, title: 'later' })),
              )) instanceof Error,
            );
          });
          assert.ok((await testTool.rejectionOf(loser)) instanceof SqlDeadlockError);
          await winner;
          testMatch.same(
            (await db.select().from(mysqlNotes).orderBy(mysqlNotes.id)).map((r) => r.id),
            [1, 2, 11, 12, 13, 14],
          );
        } finally {
          await database.execute('DROP TABLE IF EXISTS orm_drizzle_tx_note');
          await database.close();
        }
      },
    );
  },
);
