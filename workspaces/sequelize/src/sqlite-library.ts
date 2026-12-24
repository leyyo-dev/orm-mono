/** The class of sqlite3, as far as it is used here. */
type SqliteDatabaseClass = new (
  file: string,
  mode: number,
  opened: (e: Error | null) => void,
) => {
  configure(option: 'busyTimeout', ms: number): void;
  close(closed?: (e: Error | null) => void): void;
};

/** The busy timeout of the leyyo driver (`busyTimeoutMs`) when the settings have none. */
const BUSY_TIMEOUT_MS = 5000;

/** The module sqlite3, as Sequelize loads it. */
interface SqliteModule {
  readonly Database: SqliteDatabaseClass;
}

/**
 * sqlite3 as Sequelize is given it (its `dialectModule` option), with the busy timeout of the
 * leyyo driver's settings on every connection. sqlite3 sets 1 s by itself, and Sequelize opens a
 * connection for every transaction with no hook for it.
 */
class SequelizeSqliteLibraryImpl {
  /** The module whose connections wait at most `busyTimeoutMs` for the lock of the file. */
  of(library: unknown, busyTimeoutMs = BUSY_TIMEOUT_MS): object {
    const module = library as SqliteModule;
    class Database extends module.Database {
      private _isFailed = false;

      constructor(file: string, mode: number, opened: (e: Error | null) => void) {
        super(file, mode, (e) => {
          // Before Sequelize gets the connection, so before its first statement.
          if (e === null) {
            this.configure('busyTimeout', busyTimeoutMs);
          } else {
            this._isFailed = true;
          }
          opened(e);
        });
      }

      /** sqlite3 never answers the close of a database that did not open; Sequelize waits for it. */
      override close(closed?: (e: Error | null) => void): void {
        if (this._isFailed) {
          closed?.(null);
          return;
        }
        super.close(closed);
      }
    }
    return Object.create(module, { Database: { value: Database, enumerable: true } }) as object;
  }
}

/** sqlite3 as Sequelize is given it. */
export const sequelizeSqliteLibrary = new SequelizeSqliteLibraryImpl();
