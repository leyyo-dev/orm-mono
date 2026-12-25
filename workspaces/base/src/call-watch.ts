/** The longest time a Node.js timer takes. */
const LONGEST_TIMER_MS = 2_147_483_647;

/** A call that waits for its answer. */
interface WaitingCall {
  /** Ends the wait of its caller. */
  readonly fail: () => void;
  /** How long it may stay without an answer, in milliseconds; `Infinity` for no limit. */
  readonly limitMs: number;
}

/**
 * Notices a connection that fell silent: calls wait and none of them got its answer for `limitMs`
 * (`0`: no limit). A connection runs its calls one after the other, so the time counts from the
 * last answer and a call that only waits for the ones before it is not cut.
 */
export class OrmCallWatch {
  private readonly _limitMs: number;
  private readonly _onSilent: (ranMs: number) => void;
  private readonly _waiting = new Set<WaitingCall>();
  private _timer: NodeJS.Timeout | undefined;
  /** When the call that runs now began to run: with the last answer, or when it was added. */
  private _since = 0;

  /**
   * Takes the limit and what ends the connection, given how long its call ran; the waiting calls
   * fail right after it.
   */
  constructor(limitMs: number, onSilent: (ranMs: number) => void) {
    this._limitMs = limitMs;
    this._onSilent = onSilent;
  }

  /**
   * Adds a call, with a limit of its own when it has one (`Infinity`: none); while several wait,
   * the longest limit holds. The function it answers takes the call off, `false` when it failed
   * already.
   */
  add(fail: () => void, limitMs = this._limitMs): () => boolean {
    const call: WaitingCall = { fail, limitMs };
    if (this._waiting.size === 0) {
      this._since = performance.now();
    }
    this._waiting.add(call);
    if (this._timer === undefined || limitMs !== this._limitMs) {
      this._restart();
    }
    return () => {
      const isWaiting = this._waiting.delete(call);
      if (isWaiting) {
        this._since = performance.now();
        this._restart();
      }
      return isWaiting;
    };
  }

  /** How long the call that runs now has run, in milliseconds. */
  get ranMs(): number {
    return performance.now() - this._since;
  }

  /** Ends the connection, whose call ran for `ranMs`, and fails every call that waits on it. */
  end(ranMs = this.ranMs): void {
    clearTimeout(this._timer);
    this._timer = undefined;
    const calls = [...this._waiting];
    this._waiting.clear();
    this._onSilent(ranMs);
    for (const call of calls) {
      call.fail();
    }
  }

  private _restart(): void {
    clearTimeout(this._timer);
    this._timer = undefined;
    const limitMs = Math.max(0, ...[...this._waiting].map((i) => i.limitMs));
    if (this._limitMs > 0 && limitMs > 0 && limitMs !== Infinity) {
      this._timer = setTimeout(
        () => {
          this.end();
        },
        Math.min(limitMs, LONGEST_TIMER_MS),
      );
    }
  }
}
