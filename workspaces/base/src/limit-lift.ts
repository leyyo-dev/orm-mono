import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Work whose statements take as long as they take: migrations and schema work. The adapters end a
 * connection whose statement got no answer within the statement timeout and a margin; such work may
 * have lifted the server's limit (`SET LOCAL statement_timeout = 0`), or has none (an `ALTER TABLE`
 * of MySQL).
 */
export interface OrmLimitLift {
  /** Runs work without the client's limit on its statements, on whatever connection they run. */
  run<T>(work: () => T): T;
  /** Whether the running work is without the limit. */
  readonly isLifted: boolean;
}

class OrmLimitLiftImpl implements OrmLimitLift {
  private readonly _scope = new AsyncLocalStorage<true>();

  run<T>(work: () => T): T {
    return this._scope.run(true, work);
  }

  get isLifted(): boolean {
    return this._scope.getStore() === true;
  }
}

/** Lifts the client's limit on statements: `ormLimitLift.run(() => migrator.up())`. */
export const ormLimitLift: OrmLimitLift = new OrmLimitLiftImpl();
