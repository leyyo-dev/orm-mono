import { oracledb } from '@leyyo/sql-oracle/sdk';
import { testTool } from '@leyyo/core/testing';

/** A row of a table that another session holds locked, on the Oracle server of `SQL_ORACLE_*`. */
export interface LockedRow {
  /** A statement that waits for the row as long as it is locked. */
  readonly waiting: string;
  /** Lets the row go and drops the table. */
  free(): Promise<void>;
}

/** Makes the table `name` with one row and locks it. */
export async function lockedRow(name: string): Promise<LockedRow> {
  const env = testTool.envOf('SQL_ORACLE');
  const session = await oracledb.getConnection({
    user: env['user'] ?? '',
    password: env['password'] ?? '',
    connectString: `${env['host'] ?? ''}:${env['port'] ?? ''}/${env['database'] ?? ''}`,
  });
  await session.execute(`DROP TABLE IF EXISTS ${name} PURGE`);
  await session.execute(`CREATE TABLE ${name} (id NUMBER)`);
  await session.execute(`INSERT INTO ${name} VALUES (1)`);
  await session.commit();
  await session.execute(`UPDATE ${name} SET id = 2`);
  return {
    waiting: `UPDATE ${name} SET id = 3`,
    free: async () => {
      await session.rollback();
      // The server ends the dropped session of the test first; its lock is gone then.
      await session.execute('ALTER SESSION SET ddl_lock_timeout = 10');
      await session.execute(`DROP TABLE ${name} PURGE`);
      await session.close();
    },
  };
}
