/** The class of better-sqlite3, as far as it is replaced here. */
type SqliteDatabaseClass = new (...args: unknown[]) => { prepare(sql: string): object };

/** A statement that begins a transaction without saying how. */
const PLAIN_BEGIN = /^\s*BEGIN(?:\s+TRANSACTION)?\s*;?\s*$/i;

/**
 * better-sqlite3 as TypeORM is given it (its `driver` option): a transaction starts with the write
 * lock (`BEGIN IMMEDIATE`), as those of `@leyyo/sql-sqlite`.
 *
 * SQLite refuses at once, whatever the busy timeout, a write after a read of the same transaction
 * when another process wrote in between. TypeORM has no option for it and always runs
 * `BEGIN TRANSACTION`, also for the migrations and the schema it runs while it connects. A begin
 * that says how it starts (`BEGIN DEFERRED`) stays as it is.
 */
class TypeormSqliteLibraryImpl {
  /** The library with its transactions started so: better-sqlite3 or one with its API. */
  of(library: unknown): unknown {
    return class Database extends (library as SqliteDatabaseClass) {
      override prepare(sql: string): object {
        return super.prepare(PLAIN_BEGIN.test(sql) ? 'BEGIN IMMEDIATE' : sql);
      }
    };
  }
}

/** better-sqlite3 as TypeORM is given it. */
export const typeormSqliteLibrary = new TypeormSqliteLibraryImpl();
