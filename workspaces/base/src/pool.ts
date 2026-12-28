import {
  connections,
  dataSourcePools,
  DeveloperError,
  logger,
  testResets,
  type DataSourcePool,
} from '@leyyo/core';
import { OrmUnavailableError } from './orm-unavailable.error.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('OrmPool'));

/** The name of an instance created without one (`prv.7.5`). */
export const ORM_DEFAULT_NAME = 'main';

/**
 * How long the pool waits for an instance to close, in milliseconds: below the 10 seconds core
 * gives a shutdown hook, so an instance that hangs is named in the log before the hook is given up.
 */
export const ORM_CLOSE_TIMEOUT_MS = 8_000;

const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** What every instance of an adapter has, so the pool can open and close it. */
export interface OrmItem {
  /** The name of the instance, unique within its pool. */
  readonly name: string;
  /**
   * Opens or shares the connection; the adapter's host calls it at bootstrap. `signal` aborts when
   * the open is given up (`CONNECTIONS_OPEN_TIMEOUT_MS`): it fails at once then and leaves nothing
   * open.
   */
  resolve(signal?: AbortSignal): Promise<void>;
  /**
   * The first part of `resolve`, for an instance whose opening goes on with longer work (the
   * migrations of TypeORM): only its connection. At start a required instance runs it under
   * `CONNECTIONS_OPEN_TIMEOUT_MS` and the rest of `resolve` after it, under the limit of the host's
   * hook.
   */
  connect?(signal?: AbortSignal): Promise<void>;
  /** Closes the connection the instance owns; a shared one closes with its own lifecycle. */
  close(): Promise<void>;
  /**
   * The health check of the connection; the probe of an instance that is down runs it after
   * `resolve`. Without it, `resolve` alone tells that the instance is back.
   */
  ping?(): Promise<void>;
}

/**
 * What only the packages of leyyo use of a pool (`nam.1.6`): the adapters' setups and hosts.
 * @internal
 */
export interface OrmPoolLeyyo<T extends OrmItem> {
  /**
   * The area of the instances in `connections` of `@leyyo/core`: `orm-<kind>`, e.g. `orm-typeorm`,
   * so instances of two adapters with the same name stay apart.
   */
  readonly area: string;
  /** Remembers a setup until it is attached. */
  track(setup: object): void;
  /**
   * Adds an attached instance.
   * @throws {DeveloperError} `leyyo.orm.invalid-name`, `leyyo.orm.duplicate-name`.
   */
  add(setup: object, item: T): void;
  /**
   * Attaches every setup left without `.attach()`, then resolves every instance through
   * `connections` of `@leyyo/core` (area `orm-<kind>`): a required one that fails stops the start,
   * an optional one (`.optional()`) is logged as down and tried again in the background.
   * @throws {DeveloperError} the errors of `attach()` and of `resolve`.
   */
  verify(): Promise<void>;
  /**
   * Stops the background tries, then closes every instance; one that fails does not keep the
   * others open, and its error is logged as a warning. An instance that has not closed within
   * `timeoutMs` (`ORM_CLOSE_TIMEOUT_MS` by default; `0` waits without a limit) is logged once as
   * a warning and goes on closing in the background; a later failure of it is logged too.
   */
  close(timeoutMs?: number): Promise<void>;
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
  private readonly _view: OrmPoolLeyyo<T>;
  /** The instances by name: the data-source pool of `@leyyo/core`, with the errors of orm. */
  private readonly _pool: DataSourcePool<T>;

  constructor(kind: string) {
    this.kind = kind;
    this._pool = dataSourcePools.create<T>({
      errors: {
        notFound: (name) =>
          new DeveloperError(
            'leyyo.orm.not-found',
            `No ${this.kind} instance named "${name}" is attached`,
            {
              kind: this.kind,
              name,
              hint: 'The pool holds only attached setups, by name (main without one); they are attached at bootstrap at the latest.',
              fix: `Create the setup under this name, e.g. ${this._className()}.create('${name}').configure(...), or ask for a name that is attached; read it after bootstrap.`,
            },
          ),
        duplicateName: (item) =>
          new DeveloperError(
            'leyyo.orm.duplicate-name',
            `A ${this.kind} instance named "${item.name}" is already attached`,
            {
              kind: this.kind,
              name: item.name,
              hint: 'Instances of one adapter are told apart by their names; a second one with the same name could not be found again.',
              fix: `Create the "${item.name}" setup once, or give the second one another name: ${this._className()}.create('other-name').`,
            },
          ),
      },
    });
    // Back to the start in a test: testResets.$testRun() of @leyyo/core.
    testResets.register(`leyyo.orm.${kind}`, () => {
      this.$testReset();
    });
    this._view = {
      area: `orm-${kind}`,
      track: (setup) => {
        this._track(setup);
      },
      add: (setup, item) => {
        this._add(setup, item);
      },
      verify: () => this._verify(),
      close: (timeoutMs) => this._close(timeoutMs ?? ORM_CLOSE_TIMEOUT_MS),
    };
  }

  get $leyyo(): OrmPoolLeyyo<T> {
    return this._view;
  }

  get(name = ORM_DEFAULT_NAME): T {
    return this._pool.get(name);
  }

  find(name = ORM_DEFAULT_NAME): T | undefined {
    return this._pool.find(name);
  }

  list(): T[] {
    return this._pool.list();
  }

  $testReset(): void {
    this._pool.$testReset();
  }

  /** The adapter's class, for the fixes of the errors: `prisma` -> `OrmPrisma`. */
  private _className(): string {
    return `Orm${this.kind.charAt(0).toUpperCase()}${this.kind.slice(1)}`;
  }

  private _track(setup: object): void {
    this._pool.$leyyo.track(setup);
  }

  private _add(setup: object, item: T): void {
    if (!NAME.test(item.name)) {
      throw new DeveloperError(
        'leyyo.orm.invalid-name',
        `The ${this.kind} instance name "${item.name}" must be kebab-case`,
        {
          kind: this.kind,
          name: item.name,
          hint: 'Instance names are lookup keys, health check names and metric labels; kebab-case keeps them one form everywhere.',
          fix: `Give the setup a kebab-case name: ${this._className()}.create('orders-admin'), or ${this._className()}.create() for main.`,
        },
      );
    }
    this._pool.$leyyo.add(setup, item);
  }

  private async _verify(): Promise<void> {
    this._pool.$leyyo.verify();
    const area = this._view.area;
    await Promise.all(
      this._pool.list().map(async (i) => {
        let isStarting = true;
        const { isRequired } = await connections.open({
          area,
          name: i.name,
          // An ORM only sends queries: its connection opens on its first use (common-1687).
          direction: 'outbound',
          // An optional one never holds the start: its longer work goes on in the background.
          open: (signal) =>
            isStarting &&
            i.connect !== undefined &&
            connections.find(area, i.name)?.isRequired === true
              ? i.connect(signal)
              : i.resolve(signal),
          probe: async () => {
            await i.resolve();
            await i.ping?.();
          },
          unavailable: () => new OrmUnavailableError({ kind: this.kind, name: i.name, op: 'down' }),
        });
        isStarting = false;
        if (isRequired && i.connect !== undefined) {
          await i.resolve();
        }
      }),
    );
  }

  private async _close(timeoutMs: number): Promise<void> {
    connections.stop(this._view.area);
    // A close builds nothing: a setup left without .attach() was never started.
    const list = this._pool.$leyyo.attached();
    const results = await Promise.allSettled(list.map((i) => this._closeWithin(i, timeoutMs)));
    results.forEach((r, index) => {
      if (r.status === 'rejected') {
        log.warn('An ORM instance failed to close', r.reason, {
          kind: this.kind,
          name: list[index]?.name,
        });
      }
    });
  }

  /**
   * Closes an instance, waiting at most `timeoutMs`; past it the close goes on in the background
   * and its failure is logged there.
   */
  private async _closeWithin(item: T, timeoutMs: number): Promise<void> {
    const closing = (async () => {
      await item.close();
    })();
    if (timeoutMs <= 0) {
      await closing;
      return;
    }
    const fields = { kind: this.kind, name: item.name };
    const state = { isLate: false };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        state.isLate = true;
        resolve();
      }, timeoutMs);
    });
    const closed = closing.catch((e: unknown) => {
      if (!state.isLate) {
        throw e;
      }
      log.warn('An ORM instance failed to close', e, fields);
    });
    try {
      await Promise.race([closed, late]);
    } finally {
      clearTimeout(timer);
    }
    if (state.isLate) {
      log.warn('An ORM instance did not close in time; it goes on closing in the background', {
        ...fields,
        timeoutMs,
      });
    }
  }
}

/**
 * A new pool for the instances of an adapter, with its own state; each adapter package creates
 * one, once (`export const prismas = createOrmPool<OrmPrisma>('prisma')`).
 */
export function createOrmPool<T extends OrmItem>(kind: string): OrmPool<T> {
  return new OrmPoolImpl<T>(kind);
}
