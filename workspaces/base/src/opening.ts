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
