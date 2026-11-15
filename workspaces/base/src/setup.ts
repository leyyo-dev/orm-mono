import { attachGuard, connections, DeveloperError } from '@leyyo/core';
import { ORM_DEFAULT_NAME, type OrmItem, type OrmPool } from './pool.ts';

/**
 * The base of every adapter's setup (`OrmPrismaSetup`, ...): it holds the name, joins the pool's
 * list of setups attached at the start unless `.attach()` came first, and checks that each setup method is called at most once
 * and that a setup is attached once (`prv.7.3`, `prv.7.4`).
 */
export abstract class OrmSetup<T extends OrmItem> {
  /** The name given to `create`, or `main`. */
  protected readonly name: string;
  private readonly _pool: OrmPool<T>;
  private _isUsed = false;
  private _isOptional: true | undefined;

  /** Takes the adapter's pool and the name given to `create`. */
  protected constructor(pool: OrmPool<T>, name: string | undefined) {
    this._pool = pool;
    this.name = name ?? ORM_DEFAULT_NAME;
    // Where the setup is created: the adapter's `create` is skipped, its caller must be the app.
    attachGuard.check({ kind: pool.kind, name: this.name, owner: '@leyyo/orm', skipCreator: true });
    pool.$leyyo.track(this);
  }

  /**
   * Makes the instance optional: the application starts without it. When its connection cannot
   * open, it is logged as down, once, and tried again in the background (`connections` of
   * `@leyyo/core`, area `orm-<kind>`); `/infra/ready` of `@leyyo/app-infra` shows it as not
   * required. Every instance is required otherwise.
   * @throws {DeveloperError} `leyyo.orm.repeated-option` when called twice, `leyyo.orm.attached`
   * after `.attach()`.
   */
  optional(): this {
    this.assertOpen();
    this.assertOnce(this._isOptional, 'optional');
    this._isOptional = true;
    connections.markOptional(this._pool.$leyyo.area, this.name);
    return this;
  }

  /**
   * Fails when the setup is already attached.
   * @throws {DeveloperError} `leyyo.orm.attached`.
   */
  protected assertOpen(): void {
    if (this._isUsed) {
      throw new DeveloperError(
        'leyyo.orm.attached',
        `The ${this._pool.kind} setup "${this.name}" is already attached; create a new one`,
        {
          kind: this._pool.kind,
          name: this.name,
          hint: 'A setup creates one instance at attach(); after it, its options and attach() no longer reach anything.',
          fix: `Call every setup method before .attach(), and start a new setup for another instance: ${this._className()}.create('other-name').`,
        },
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
        `.${method}() can be called once on the ${this._pool.kind} setup "${this.name}"`,
        {
          kind: this._pool.kind,
          name: this.name,
          method,
          hint: 'Each setup method sets one group of options; a second call would silently replace the first.',
          fix: `Pass all of it in one .${method}(...) call; for another instance, start a new setup: ${this._className()}.create('other-name').`,
        },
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
        `The ${this._pool.kind} setup "${this.name}" needs .${method}(...) before .attach()`,
        {
          kind: this._pool.kind,
          name: this.name,
          method,
          hint: `.${method}(...) is required: the instance cannot be built without it (see the setup table of the adapter's README).`,
          fix: `Add it to the setup: ${this._className()}.create(${this.name === ORM_DEFAULT_NAME ? '' : `'${this.name}'`}).${method}(...); a setup left without .attach() is attached at bootstrap.`,
        },
      );
    }
    return value;
  }

  /** The adapter's class, for the fixes of the errors: `prisma` -> `OrmPrisma`. */
  private _className(): string {
    const kind = this._pool.kind;
    return `Orm${kind.charAt(0).toUpperCase()}${kind.slice(1)}`;
  }

  /**
   * Marks the setup used and adds the instance to the pool; the adapter's `attach()` ends with it.
   * The caller was checked where the setup was created (`attachGuard`), so the pool may attach it
   * at the start.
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
