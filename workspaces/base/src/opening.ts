import { logger } from '@leyyo/core';
import { OrmUnavailableError } from './orm-unavailable.error.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('OrmOpening'));

/** The instance an opening is for, for its error and its logs. */
export interface OrmOpenContext {
  /** The kind of the adapter, e.g. `prisma`. */
  readonly kind: string;
  /** The name of the instance. */
  readonly name: string;
}

/** One step of an opening whose library takes no signal. */
export interface OrmOpenStep<T> {
  /** Runs the step. */
  run(): Promise<T>;
  /** Closes what the step made when it ends after the opening was given up. */
  drop?(late: T): Promise<unknown>;
}

/**
 * The opening of an instance's connection: one at a time, and a close that closes what a running
 * opening made (the single flight of the leyyo `dsr` connections). Each instance of an adapter
 * creates one (`createOrmOpening()`).
 * @internal
 */
export interface OrmOpening {
  /**
   * Runs `open` when no opening runs; a call while one runs joins it, so two calls never open two
   * connections. A failed opening is forgotten: the next call tries again.
   * @throws {unknown} the error of `open`, to every caller that joined it.
   */
  run(open: () => Promise<void>): Promise<void>;
  /**
   * Runs a step of the opening, or fails as soon as `signal` aborts (the deadline of a shared open,
   * `CONNECTIONS_OPEN_TIMEOUT_MS` of `@leyyo/core`): the library goes on behind it, and what it
   * still makes is closed by `drop`.
   * @throws {OrmUnavailableError} when `signal` aborts; {unknown} the error of the step.
   */
  within<T>(
    signal: AbortSignal | undefined,
    context: OrmOpenContext,
    step: OrmOpenStep<T>,
  ): Promise<T>;
  /**
   * Cleans up after a failed opening with `forget`, whose own failure is logged. Not waited for
   * when `signal` aborted: a library may wait there for the server that did not answer.
   */
  cleaned(
    signal: AbortSignal | undefined,
    context: OrmOpenContext,
    forget: () => Promise<unknown>,
  ): Promise<void>;
  /**
   * Waits until a running opening has ended, its failure ignored. An instance's `close()` awaits
   * it first, so it closes what that opening made instead of leaving it open.
   */
  settled(): Promise<void>;
}

class OrmOpeningImpl implements OrmOpening {
  private _running: Promise<void> | undefined;

  run(open: () => Promise<void>): Promise<void> {
    if (this._running !== undefined) {
      return this._running;
    }
    const running = (async () => {
      await open();
    })();
    this._running = running;
    const clear = (): void => {
      if (this._running === running) {
        this._running = undefined;
      }
    };
    // The callers handle the failure; this branch only forgets the opening.
    running.then(clear, clear);
    return running;
  }

  async within<T>(
    signal: AbortSignal | undefined,
    context: OrmOpenContext,
    step: OrmOpenStep<T>,
  ): Promise<T> {
    if (signal === undefined) {
      return step.run();
    }
    const unavailable = (): OrmUnavailableError =>
      new OrmUnavailableError({ ...context, op: 'connect', reason: 'aborted' });
    if (signal.aborted) {
      throw unavailable();
    }
    const aborted = Promise.withResolvers<never>();
    const state = { isAborted: false };
    const onAbort = (): void => {
      state.isAborted = true;
      aborted.reject(unavailable());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const running = (async () => step.run())();
    try {
      return await Promise.race([running, aborted.promise]);
    } catch (e) {
      if (state.isAborted) {
        // A step that fails late made nothing.
        void running.then(
          (late) => this._clean(context, async () => step.drop?.(late)),
          () => undefined,
        );
      }
      throw e;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async cleaned(
    signal: AbortSignal | undefined,
    context: OrmOpenContext,
    forget: () => Promise<unknown>,
  ): Promise<void> {
    const cleaning = this._clean(context, forget);
    if (signal?.aborted !== true) {
      await cleaning;
    }
  }

  private async _clean(context: OrmOpenContext, forget: () => Promise<unknown>): Promise<void> {
    try {
      await forget();
    } catch (e) {
      log.warn('An ORM connection that failed to open did not close', e, { ...context });
    }
  }

  async settled(): Promise<void> {
    await this._running?.catch(() => undefined);
  }
}

/**
 * A new opening for one instance, with its own state; an adapter's instance keeps it in a private
 * field.
 * @internal
 */
export function createOrmOpening(): OrmOpening {
  return new OrmOpeningImpl();
}
