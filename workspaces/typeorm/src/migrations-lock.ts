import { setTimeout as sleep } from 'node:timers/promises';
import { OrmUnavailableError } from '@leyyo/orm';

/** How long a process waits before it asks for the lock again, and how long it asks at all. */
const ASK_AGAIN_MS = 250;
const MAX_WAIT_MS = 10 * 60 * 1000;

/** One try to take a lock: `take` answers whether it did, `free` gives it back or ends the try. */
interface MigrationsLockTry {
  take(): Promise<boolean>;
  free(): Promise<void>;
}

/** Waits for the lock under which one process at a time runs migrations. */
class TypeormMigrationsLockImpl {
  /**
   * Runs `run` while the lock is held; asks for it without blocking, again and again.
   * @throws {OrmUnavailableError} `migrations-lock`, when another process holds it for 10 minutes.
   */
  async hold<T>(name: string, lock: MigrationsLockTry, run: () => Promise<T>): Promise<T> {
    const until = Date.now() + MAX_WAIT_MS;
    for (;;) {
      try {
        if (await lock.take()) {
          return await run();
        }
      } finally {
        await lock.free();
      }
      if (Date.now() > until) {
        throw new OrmUnavailableError({ kind: 'typeorm', name, op: 'migrations-lock' });
      }
      await sleep(ASK_AGAIN_MS);
    }
  }
}

/** The wait for the lock of the migrations. */
export const typeormMigrationsLock = new TypeormMigrationsLockImpl();
