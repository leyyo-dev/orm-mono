import { DeveloperError } from '@leyyo/core';
import { ORM_DEFAULT_NAME, type OrmItem, type OrmPool } from './pool.ts';

/**
 * The base of every adapter's setup (`OrmPrismaSetup`, ...): it holds the name, joins the pool's
 * list of setups that must be attached, and checks that each setup method is called at most once
 * and that a setup is attached once (`prv.7.3`, `prv.7.4`).
 */
export abstract class OrmSetup<T extends OrmItem> {
  /** The name given to `create`, or `main`. */
  protected readonly name: string;
  private readonly _pool: OrmPool<T>;
  private _isUsed = false;

  /** Takes the adapter's pool and the name given to `create`. */
  protected constructor(pool: OrmPool<T>, name: string | undefined) {
    this._pool = pool;
    this.name = name ?? ORM_DEFAULT_NAME;
    pool.$leyyo.track(this);
  }

  /**
   * Fails when the setup is already attached.
   * @throws {DeveloperError} `leyyo.orm.attached`.
   */
  protected assertOpen(): void {
    if (this._isUsed) {
      throw new DeveloperError(
        'leyyo.orm.attached',
        'This setup is already attached; create a new one',
        { kind: this._pool.kind, name: this.name },
      );
    }
  }

  /**
   * Fails when a setup method was called before (its value is set).
   * @throws {DeveloperError} `leyyo.orm.repeated-option`.
   */
  protected assertOnce(value: unknown, method: string): void {
    if (value !== undefined) {
      throw new DeveloperError(
        'leyyo.orm.repeated-option',
        `.${method}() can be called once on a setup`,
        { kind: this._pool.kind, name: this.name, method },
      );
    }
  }

  /**
   * Fails when a required setup method was not called.
   * @throws {DeveloperError} `leyyo.orm.missing-options`.
   */
  protected assertGiven<V>(value: V | undefined, method: string): V {
    if (value === undefined) {
      throw new DeveloperError(
        'leyyo.orm.missing-options',
        `A setup needs .${method}(...) before .attach()`,
        { kind: this._pool.kind, name: this.name, method },
      );
    }
    return value;
  }

  /**
   * Marks the setup used and adds the instance to the pool; the adapter's `attach()` ends with it.
   * The adapter calls `attachGuard.check(...)` of `@leyyo/core` itself before, with its own package
   * as the owner: the guard skips only the frames of the core and of that package, so a check made
   * here would name `@leyyo/orm` as the caller.
   * @throws {DeveloperError} `leyyo.orm.attached`, `leyyo.orm.invalid-name`,
   * `leyyo.orm.duplicate-name`.
   */
  protected finish(create: () => T): T {
    this.assertOpen();
    const item = create();
    this._pool.$leyyo.add(this, item);
    this._isUsed = true;
    return item;
  }
}
