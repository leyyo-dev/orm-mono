import { DeveloperError, testResets } from '@leyyo/core';

/** The name of an instance created without one (`prv.7.5`). */
export const ORM_DEFAULT_NAME = 'main';

const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** What every instance of an adapter has, so the pool can open and close it. */
export interface OrmItem {
  /** The name of the instance, unique within its pool. */
  readonly name: string;
  /** Opens or shares the connection; the adapter's host calls it at bootstrap. */
  resolve(): Promise<void>;
  /** Closes the connection the instance owns; a shared one closes with its own lifecycle. */
  close(): Promise<void>;
}

/**
 * What only the packages of leyyo use of a pool (`nam.1.6`): the adapters' setups and hosts.
 * @internal
 */
export interface OrmPoolLeyyo<T extends OrmItem> {
  /** Remembers a setup until it is attached. */
  track(setup: object): void;
  /**
   * Adds an attached instance.
   * @throws {DeveloperError} `leyyo.orm.invalid-name`, `leyyo.orm.duplicate-name`.
   */
  add(setup: object, item: T): void;
  /**
   * Stops the start when a setup was never attached, then resolves every instance.
   * @throws {DeveloperError} `leyyo.orm.not-attached` and the errors of `resolve`.
   */
  verify(): Promise<void>;
  /** Closes every instance; one that fails does not keep the others open. */
  close(): Promise<void>;
}

/** The instances of one adapter, by name: `prismas.get('reports')`. */
export interface OrmPool<T extends OrmItem> {
  /** The kind of the instances, e.g. `prisma`; it is in the params of the pool's errors. */
  readonly kind: string;
  /**
   * The instance of the name (`main` when none is given).
   * @throws {DeveloperError} `leyyo.orm.not-found` when there is none.
   */
  get(name?: string): T;
  /** The instance of the name, or `undefined`. */
  find(name?: string): T | undefined;
  /** Every instance, in the order they were attached. */
  list(): T[];
  /** Only for tests: forgets every instance and setup. */
  $testReset(): void;
  /**
   * The view of the pool for the packages of leyyo.
   * @internal
   */
  readonly $leyyo: OrmPoolLeyyo<T>;
}

class OrmPoolImpl<T extends OrmItem> implements OrmPool<T> {
  readonly kind: string;
  private readonly _items = new Map<string, T>();
  private readonly _pending = new Set<object>();
  private readonly _view: OrmPoolLeyyo<T>;

  constructor(kind: string) {
    this.kind = kind;
    // Back to the start in a test: testResets.$testRun() of @leyyo/core.
    testResets.register(`leyyo.orm.${kind}`, () => {
      this.$testReset();
    });
    this._view = {
      track: (setup) => {
        this._track(setup);
      },
      add: (setup, item) => {
        this._add(setup, item);
      },
      verify: () => this._verify(),
      close: () => this._close(),
    };
  }

  get $leyyo(): OrmPoolLeyyo<T> {
    return this._view;
  }

  get(name = ORM_DEFAULT_NAME): T {
    const found = this._items.get(name);
    if (found === undefined) {
      throw new DeveloperError('leyyo.orm.not-found', 'No instance of this name', {
        kind: this.kind,
        name,
      });
    }
    return found;
  }

  find(name = ORM_DEFAULT_NAME): T | undefined {
    return this._items.get(name);
  }

  list(): T[] {
    return [...this._items.values()];
  }

  $testReset(): void {
    this._items.clear();
    this._pending.clear();
  }

  private _track(setup: object): void {
    this._pending.add(setup);
  }

  private _add(setup: object, item: T): void {
    if (!NAME.test(item.name)) {
      throw new DeveloperError('leyyo.orm.invalid-name', 'An instance name is kebab-case', {
        kind: this.kind,
        name: item.name,
      });
    }
    if (this._items.has(item.name)) {
      throw new DeveloperError(
        'leyyo.orm.duplicate-name',
        'An instance of this name is already attached',
        { kind: this.kind, name: item.name },
      );
    }
    this._pending.delete(setup);
    this._items.set(item.name, item);
  }

  private async _verify(): Promise<void> {
    if (this._pending.size > 0) {
      throw new DeveloperError('leyyo.orm.not-attached', 'A setup was created but never attached', {
        kind: this.kind,
        count: this._pending.size,
      });
    }
    await Promise.all(this.list().map((i) => i.resolve()));
  }

  private async _close(): Promise<void> {
    await Promise.allSettled(this.list().map((i) => i.close()));
  }
}

/**
 * A new pool for the instances of an adapter, with its own state; each adapter package creates
 * one, once (`export const prismas = createOrmPool<OrmPrisma>('prisma')`).
 */
export function createOrmPool<T extends OrmItem>(kind: string): OrmPool<T> {
  return new OrmPoolImpl<T>(kind);
}
