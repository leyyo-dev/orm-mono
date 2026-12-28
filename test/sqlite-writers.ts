// Processes that read and then write one SQLite file at the same time, for the tests of the
// SQLite types: `sqliteWriters` starts them in a test, `sqliteWriter` is what each of them runs
// (`test/fixtures/sqlite-writer.ts` of a workspace).
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

/** What a process did. */
export interface SqliteWriterReport {
  readonly written: number;
  /** The rounds SQLite refused for a lock (`database is locked`). */
  readonly locked: number;
}

/** The two statements of a round, run in one transaction of the ORM. */
interface SqliteCounter {
  read(sql: string): Promise<{ n: number | bigint }[]>;
  write(sql: string): Promise<unknown>;
}

/** An ORM on the file, as a process writes with it. */
interface SqliteWriterOrm {
  open(file: string): Promise<void>;
  /** Runs `work` in a transaction of the ORM with its default options. */
  transaction(work: (counter: SqliteCounter) => Promise<void>): Promise<unknown>;
  close(): Promise<void>;
}

/** Whether an error, or one under it, is SQLite's refusal for a lock. */
function isLocked(e: unknown): boolean {
  for (let error = e; error instanceof Error; error = error.cause) {
    if (/database is locked|SQLITE_BUSY|SocketTimeout/.test(error.message)) {
      return true;
    }
  }
  return false;
}

/**
 * A process of `sqliteWriters`: it opens the file, says `ready`, and on `go` raises the counter
 * `rounds` times, reading it and writing it back in one transaction.
 */
export async function sqliteWriter(orm: SqliteWriterOrm): Promise<void> {
  const [file = '', rounds = '1'] = process.argv.slice(2);
  await orm.open(file);
  const go = once(process, 'message');
  process.send?.('ready');
  await go;
  let written = 0;
  let locked = 0;
  for (let index = 0; index < Number(rounds); index += 1) {
    try {
      await orm.transaction(async (counter) => {
        const [row] = await counter.read('SELECT n FROM counter');
        // The other processes run between the read and the write.
        await sleep(2);
        await counter.write(`UPDATE counter SET n = ${String(Number(row?.n ?? 0) + 1)}`);
      });
      written += 1;
    } catch (e) {
      if (!isLocked(e)) {
        throw e;
      }
      locked += 1;
    }
  }
  await orm.close();
  const report: SqliteWriterReport = { written, locked };
  process.send?.(report, () => {
    process.disconnect?.();
  });
}

/**
 * Runs the fixture in three processes, ten transactions each, on a new file with a counter; what
 * each did, and the counter at the end.
 */
export async function sqliteWriters(
  fixture: string,
  file: string,
): Promise<{ readonly reports: SqliteWriterReport[]; readonly counter: unknown }> {
  const database = new DatabaseSync(file, { timeout: 20_000 });
  try {
    database.exec('CREATE TABLE counter (n INTEGER NOT NULL); INSERT INTO counter (n) VALUES (0)');
    const children = Array.from({ length: 3 }, () =>
      fork(fixture, [file, '10'], {
        // The sources of the packages, as the tests themselves; the built ones with `--mode dist`.
        execArgv: [
          '--import',
          'tsx',
          ...(process.env['MODE'] === 'dist' ? [] : ['--conditions=@leyyo/orm-mono']),
        ],
      }),
    );
    // A process still writes its compile cache as it ends, into the temp folder of the test file.
    const ended = children.map((child) => once(child, 'exit'));
    await Promise.all(children.map((child) => once(child, 'message')));
    const reports = children.map(async (child) => {
      const [report] = (await once(child, 'message')) as [SqliteWriterReport];
      return report;
    });
    for (const child of children) {
      child.send('go');
    }
    const done = await Promise.all(reports);
    await Promise.all(ended);
    return { reports: done, counter: database.prepare('SELECT n FROM counter').get()?.['n'] };
  } finally {
    database.close();
  }
}

/** What a process that wants the write lock of a file runs; it says whether it got it. */
const LOCKER = `
const { DatabaseSync } = require('node:sqlite');
const database = new DatabaseSync(process.argv[1]);
let isLocked = true;
try {
  database.exec('BEGIN IMMEDIATE');
} catch {
  isLocked = false;
}
process.once('message', () => {
  database.close();
  process.disconnect();
});
process.send(isLocked);
`;

/**
 * Runs `work` while another process holds the write lock of the file, so what takes the lock is
 * refused after the busy timeout and what only reads goes on; `work` is told whether that process
 * got the lock. A process of its own: the locks of a file do not hold between two copies of SQLite
 * (`node:sqlite`, better-sqlite3, sqlite3) in one process.
 */
export async function whileSqliteLocked(
  file: string,
  work: (isLocked: boolean) => Promise<void>,
): Promise<void> {
  const child = spawn(process.execPath, ['-e', LOCKER, file], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const [isLocked] = (await once(child, 'message')) as [boolean];
  try {
    await work(isLocked);
  } finally {
    const exited = once(child, 'exit');
    child.send('release');
    await exited;
  }
}
