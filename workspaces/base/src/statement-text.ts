/** Whose rules a text follows. */
type StatementDialect = 'postgres' | 'mysql';

/** A piece of a text, up to `end`: a comment, the `;` between two statements, or something else. */
interface Piece {
  readonly kind: 'comment' | 'separator' | 'blank' | 'code';
  readonly end: number;
}

/** What needs no look between two statements. */
const PLAIN = /[^'"`$;/#\-\s]+/y;
const BLANKS = /\s+/y;
/** The start of a dollar quote of PostgreSQL. */
const DOLLAR_TAG = /\$(?:[A-Za-z_]\w*)?\$/y;
/** What starts a comment that MySQL and MariaDB run: `/*!40000 ALTER TABLE ...`. */
const RUN_COMMENT = /\/\*M?!\d*/y;

/**
 * Finds the statements of SQL texts for the guards of the adapters. Every statement passes them and
 * the ORMs write values into some, so it reads quotes and comments as the server does, in one pass
 * and without a pattern that repeats a repeat.
 */
export interface StatementText {
  /**
   * The statements of a text, each without the blanks and comments before it: split at the `;`
   * outside quotes and comments.
   */
  statementsOf(sql: string, dialect: StatementDialect): readonly string[];
  /** The first statement and all behind it, without the blanks and comments before it. */
  startOf(sql: string, dialect: StatementDialect): string;
  /** The optimizer hints of a MySQL text (`/*+` to its end). */
  hintsOf(sql: string): readonly string[];
}

class StatementTextImpl implements StatementText {
  statementsOf(sql: string, dialect: StatementDialect): readonly string[] {
    const statements: string[] = [];
    let start: number | undefined;
    for (let at = 0; at < sql.length;) {
      const { kind, end } = this._pieceAt(sql, at, dialect);
      if (kind === 'separator' && start !== undefined) {
        statements.push(sql.slice(start, at));
        start = undefined;
      } else if (kind === 'code') {
        start ??= at;
      }
      at = end;
    }
    if (start !== undefined) {
      statements.push(sql.slice(start));
    }
    return statements;
  }

  startOf(sql: string, dialect: StatementDialect): string {
    for (let at = 0; at < sql.length;) {
      const { kind, end } = this._pieceAt(sql, at, dialect);
      if (kind === 'code') {
        return sql.slice(at);
      }
      at = end;
    }
    return '';
  }

  hintsOf(sql: string): readonly string[] {
    const hints: string[] = [];
    for (let at = 0; at < sql.length;) {
      const { kind, end } = this._pieceAt(sql, at, 'mysql');
      if (kind === 'comment' && sql.startsWith('/*+', at)) {
        hints.push(sql.slice(at, end));
      }
      at = end;
    }
    return hints;
  }

  private _pieceAt(sql: string, at: number, dialect: StatementDialect): Piece {
    const char = sql.charAt(at);
    if (char === ';') {
      return { kind: 'separator', end: at + 1 };
    }
    const blanks = this._match(BLANKS, sql, at);
    if (blanks !== undefined) {
      return { kind: 'blank', end: at + blanks.length };
    }
    if (dialect === 'mysql') {
      // Its content is a part of the statement.
      const run = this._match(RUN_COMMENT, sql, at);
      if (run !== undefined) {
        return { kind: 'blank', end: at + run.length };
      }
    }
    const comment = this._endOfComment(sql, at, dialect);
    return comment === undefined
      ? { kind: 'code', end: this._endOfCode(sql, at, dialect) }
      : { kind: 'comment', end: comment };
  }

  private _endOfComment(sql: string, at: number, dialect: StatementDialect): number | undefined {
    const isMysql = dialect === 'mysql';
    const isLine =
      // MySQL takes `--` for one only before a blank: `5--2` is a sum.
      (sql.startsWith('--', at) && !(isMysql && /\S/.test(sql.charAt(at + 2)))) ||
      (isMysql && sql.startsWith('#', at));
    if (isLine) {
      return this._after(sql, '\n', at);
    }
    if (!sql.startsWith('/*', at)) {
      return undefined;
    }
    return isMysql ? this._after(sql, '*/', at + 2) : this._endOfNested(sql, at + 2);
  }

  /** The end of a block comment of PostgreSQL, where they nest. */
  private _endOfNested(sql: string, from: number): number {
    let depth = 1;
    let at = from;
    while (at < sql.length && depth > 0) {
      if (sql.startsWith('/*', at)) {
        depth += 1;
        at += 2;
      } else if (sql.startsWith('*/', at)) {
        depth -= 1;
        at += 2;
      } else {
        at += 1;
      }
    }
    return at;
  }

  /** The end of the quote or the words that begin at `at`. */
  private _endOfCode(sql: string, at: number, dialect: StatementDialect): number {
    const char = sql.charAt(at);
    if (char === "'" || char === '"' || (char === '`' && dialect === 'mysql')) {
      const hasEscapes =
        dialect === 'mysql'
          ? char !== '`'
          : char === "'" && /(?:^|\W)e$/i.test(sql.slice(Math.max(0, at - 2), at));
      // A doubled quote is just two quotes side by side.
      return hasEscapes ? this._endOfEscaped(sql, char, at + 1) : this._after(sql, char, at + 1);
    }
    if (char === '$' && dialect === 'postgres' && !/\w/.test(sql.charAt(at - 1))) {
      const tag = this._match(DOLLAR_TAG, sql, at);
      if (tag !== undefined) {
        return this._after(sql, tag, at + tag.length);
      }
    }
    return at + (this._match(PLAIN, sql, at)?.length ?? 1);
  }

  /** The end of a quote in which a backslash escapes the next character. */
  private _endOfEscaped(sql: string, quote: string, from: number): number {
    let at = from;
    while (at < sql.length && sql.charAt(at) !== quote) {
      at += sql.charAt(at) === '\\' ? 2 : 1;
    }
    return Math.min(at + 1, sql.length);
  }

  private _after(sql: string, end: string, from: number): number {
    const at = sql.indexOf(end, from);
    return at === -1 ? sql.length : at + end.length;
  }

  private _match(pattern: RegExp, sql: string, at: number): string | undefined {
    pattern.lastIndex = at;
    return pattern.exec(sql)?.[0];
  }
}

/** The reader of the statements the guards watch. */
export const statementText: StatementText = new StatementTextImpl();
