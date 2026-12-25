import { statementText } from './statement-text.ts';

/** A cheap look first: every statement passes here, also one of megabytes. */
const MENTIONS_LIMIT = /statement_timeout/i;
/** How much of a statement is read: one that sets a limit or ends a transaction is short. */
const HEAD_LENGTH = 300;
/** A statement that sets the limit, up to its value. */
const SETS_LIMIT = /^set\s+(?:(local|session)\s+)?"?statement_timeout"?\s*(?:=|to\b)/i;
/** The function that sets it, anywhere in a statement. */
const CONFIGURES_LIMIT = /set_config\s*\(\s*'statement_timeout'/i;
/** The value of the function and whether it is local, right behind the name. */
const CONFIGURED = /^\s*,\s*'([^']*)'\s*,\s*(true|false)\s*\)/i;
/** The function with a value that cannot be read (`$1`), yet surely for the session. */
const IS_FOR_SESSION = /,\s*false\s*\)/i;
/** A value with its unit; one that cannot be read lifts the limit. */
const VALUE = /^(\d+)\s*(us|ms|s|min|h|d)?$/;
/** It goes back to the setting of the connection. */
const RESETS_LIMIT = /^(?:reset\s+(?:"?statement_timeout"?|all)|discard\s+all)\b/i;
const BEGINS = /^(?:begin|start\s+transaction)\b/i;
/** The end of a transaction, with what it does; `ROLLBACK TO` is read before it. */
const ENDS = /^(?:(commit|end|prepare\s+transaction)|rollback|abort)\b/i;
/** The next transaction begins at once. */
const CHAINS = /\band\s+chain\b/i;
const SAVEPOINT = /^savepoint\s+(\S+)/i;
const RELEASES_SAVEPOINT = /^release\s+(?:savepoint\s+)?(\S+)/i;
const BACK_TO_SAVEPOINT = /^rollback\s+(?:(?:work|transaction)\s+)?to\s+(?:savepoint\s+)?(\S+)/i;
/** The units of PostgreSQL's time settings, in milliseconds. */
const UNITS: Readonly<Record<string, number>> = {
  us: 0.001,
  ms: 1,
  s: 1_000,
  min: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** What holds, in milliseconds; `Infinity`: no limit; `undefined`: that of the connection. */
interface Limits {
  readonly session?: number | undefined;
  readonly local?: number | undefined;
}

interface State {
  readonly now: Limits;
  /** What held when the running transaction began; `undefined` outside one. */
  readonly before?: Limits | undefined;
  /** What held at each savepoint of the transaction, the last one at the end. */
  readonly savepoints: readonly { readonly name: string; readonly limits: Limits }[];
}

const NOTHING: State = { now: {}, savepoints: [] };

/** What the answer to a text tells; `undefined` when the text changed nothing. */
type Settle = ((e: unknown, result: unknown) => void) | undefined;

/**
 * The `statement_timeout` that the statements of one client set. A text is read as it is sent, since
 * others may be sent before its answer, and read again when the answer says it went another way. In
 * doubt the limit counts as lifted for the running transaction: a wait too long only delays the news
 * of a lost server, one too short ends healthy work.
 */
export class PgLimits {
  private _state = NOTHING;

  /** The limit that holds now, in milliseconds; `0`: that of the connection. */
  get current(): number {
    const { local, session } = this._state.now;
    return local ?? session ?? 0;
  }

  /** The client is given out again: no transaction outlives a checkout. */
  release(): void {
    this._state = this._end(this._state, false);
  }

  /**
   * Reads a text that is sent now: the limit it runs with, in milliseconds, and what to call with
   * its answer.
   */
  send(sql: string): { readonly limitMs: number; readonly settle: Settle } {
    const sent = this._state;
    const isRead = sql.length <= HEAD_LENGTH || MENTIONS_LIMIT.test(sql) || sql.includes(';');
    const statements = isRead ? statementText.statementsOf(sql, 'postgres') : [];
    const noted = this._note(sent, statements, []);
    // A `COMMIT` still runs with the limit it ends.
    const before = this.current;
    this._state = noted;
    const isLifted =
      statements.length > 1 &&
      statements.some((i) => SETS_LIMIT.test(i) || CONFIGURES_LIMIT.test(i));
    return {
      limitMs: isLifted ? Infinity : Math.max(before, this.current),
      settle:
        noted === sent
          ? undefined
          : (e, result) => {
              // One sent behind it changed the limits again: they hold.
              if (this._state === noted) {
                this._state = this._settled(sent, noted, statements, e, result);
              }
            },
    };
  }

  private _settled(
    sent: State,
    noted: State,
    statements: readonly string[],
    e: unknown,
    result: unknown,
  ): State {
    if (e === null || e === undefined) {
      // A `COMMIT` of a failed transaction is answered with `ROLLBACK`.
      const results: readonly unknown[] = Array.isArray(result) ? result : [result];
      const commands = results.map((i) => (i as { command?: unknown } | undefined)?.command);
      return commands.includes('ROLLBACK') && commands.length === statements.length
        ? this._note(sent, statements, commands)
        : noted;
    }
    if (statements.length === 1) {
      const hasEnded = sent.before !== undefined && noted.before === undefined;
      return hasEnded ? this._end(sent, false) : sent;
    }
    if (noted.before !== undefined) {
      return noted;
    }
    // Nobody knows which of them ran.
    const session = Math.max(sent.now.session ?? 0, noted.now.session ?? 0);
    return { now: session === 0 ? {} : { session }, savepoints: [] };
  }

  /** The state behind the statements; `commands` are those the server answered with, if known. */
  private _note(sent: State, statements: readonly string[], commands: readonly unknown[]): State {
    let state = sent;
    statements.forEach((statement, index) => {
      state = this._noteOne(state, statement, commands[index] === 'ROLLBACK');
    });
    // Several outside a transaction are one of their own.
    return statements.length > 1 && state.before === undefined && state.now.local !== undefined
      ? { ...state, now: { session: state.now.session } }
      : state;
  }

  private _noteOne(state: State, statement: string, isRolledBack: boolean): State {
    const head = statement.slice(0, HEAD_LENGTH);
    if (BEGINS.test(head)) {
      return state.before === undefined ? this._begin(state) : state;
    }
    const savepoint = this._noteSavepoint(state, head);
    if (savepoint !== undefined) {
      return savepoint;
    }
    const end = ENDS.exec(head);
    if (end !== null) {
      const ended = this._end(state, end[1] !== undefined && !isRolledBack);
      return CHAINS.test(head) ? this._begin(ended) : ended;
    }
    if (RESETS_LIMIT.test(head)) {
      return { ...state, now: {} };
    }
    const set = SETS_LIMIT.exec(head);
    if (set !== null) {
      const limit = this._valueOf(head.slice(set[0].length));
      return this._set(state, set[1]?.toLowerCase() === 'local', limit);
    }
    const call = CONFIGURES_LIMIT.exec(statement);
    if (call === null) {
      return state;
    }
    const start = call.index + call[0].length;
    const rest = statement.slice(start, start + HEAD_LENGTH);
    const known = CONFIGURED.exec(rest);
    return known === null
      ? this._set(state, !IS_FOR_SESSION.test(rest), Infinity)
      : this._set(state, known[2]?.toLowerCase() === 'true', this._valueOf(known[1] ?? ''));
  }

  private _noteSavepoint(state: State, head: string): State | undefined {
    const { now, savepoints } = state;
    const made = SAVEPOINT.exec(head)?.[1]?.toLowerCase();
    if (made !== undefined) {
      return { ...state, savepoints: [...savepoints, { name: made, limits: now }] };
    }
    const back = BACK_TO_SAVEPOINT.exec(head)?.[1]?.toLowerCase();
    if (back !== undefined) {
      const at = savepoints.findLastIndex((i) => i.name === back);
      return {
        ...state,
        now: savepoints[at]?.limits ?? { ...now, local: Infinity },
        savepoints: savepoints.slice(0, at + 1),
      };
    }
    const released = RELEASES_SAVEPOINT.exec(head)?.[1]?.toLowerCase();
    if (released === undefined) {
      return undefined;
    }
    const at = savepoints.findLastIndex((i) => i.name === released);
    return at === -1 ? state : { ...state, savepoints: savepoints.slice(0, at) };
  }

  private _begin(state: State): State {
    const now = { session: state.now.session };
    return { now, before: now, savepoints: [] };
  }

  /** Behind the end of a transaction: a rollback undoes what it set for the session too. */
  private _end(state: State, isCommitted: boolean): State {
    const { session } = isCommitted ? state.now : (state.before ?? state.now);
    return { now: { session }, savepoints: [] };
  }

  private _set(state: State, isLocal: boolean, limit: number | undefined): State {
    // One for the session replaces a local one of the same transaction too.
    const now = isLocal ? { session: state.now.session, local: limit } : { session: limit };
    return { ...state, now };
  }

  /**
   * The time a value sets: none (`Infinity`) for `0` and for one that cannot be read, `undefined`
   * for `DEFAULT`.
   */
  private _valueOf(text: string): number | undefined {
    const plain = text.replaceAll("'", '').trim();
    if (plain.toLowerCase() === 'default') {
      return undefined;
    }
    const [, value, unit = 'ms'] = VALUE.exec(plain) ?? [];
    const ms = Math.ceil(Number(value ?? 0) * (UNITS[unit] ?? 1));
    return ms === 0 ? Infinity : ms;
  }
}
