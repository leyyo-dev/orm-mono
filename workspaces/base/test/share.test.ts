import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { connections, Logger, ServiceUnavailableError } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { ormShare, type OrmShareable } from '@leyyo/orm';

/** A connection of a data source, as far as sharing needs it. */
class Source implements OrmShareable {
  readonly $leyyo: OrmShareable['$leyyo'];
  opened = 0;
  constructor(
    readonly name: string,
    options: object,
    library?: unknown,
    private readonly _error?: Error,
  ) {
    this.$leyyo = { options: () => options, library };
  }
  connect(): Promise<void> {
    this.opened++;
    return this._error === undefined ? Promise.resolve() : Promise.reject(this._error);
  }
}

const CONTEXT = { kind: 'sample', name: 'main' };
const SERVER = { host: 'db.test', port: 5432, database: 'shop', user: 'app', password: 'secret' };

/** What was logged as a warning. */
function warnings(): unknown[][] {
  const calls: unknown[][] = [];
  vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
    (...args: unknown[]) => {
      calls.push(args);
    },
  );
  return calls;
}

afterEach(() => {
  vi.restoreAllMocks();
  connections.$testReset();
});

describe('ormShare', () => {
  test('[orm-t265] when a connection opens (eager) and options left out never keep it from being shared', () => {
    const calls = warnings();
    const attached = new Source('main', { ...SERVER, eager: true });
    assert.equal(ormShare.find(new Source('own', SERVER), [attached], CONTEXT), attached);
    const own = new Source('own', { ...SERVER, eager: false, pool: undefined });
    assert.equal(ormShare.find(own, [attached], CONTEXT), attached);
    assert.equal(calls.length, 0);
  });

  test('[orm-t266] a connection to the same database that differs in another option is not shared, with a warning that names the options, never their values', () => {
    const calls = warnings();
    const own = new Source('own', { ...SERVER, password: 'other', pool: { max: 3 } });
    assert.equal(ormShare.find(own, [new Source('main', SERVER)], CONTEXT), undefined);
    assert.equal(calls.length, 1);
    const [message, fields] = calls[0] ?? [];
    assert.match(String(message), /pool of its own/);
    testMatch.like(fields, { ...CONTEXT, connection: 'main', differs: ['password', 'pool'] });
    assert.ok(!JSON.stringify(calls).includes('secret'));
    // Another database, or another user, is another connection on purpose.
    ormShare.find(new Source('own', { ...SERVER, database: 'stock' }), [own], CONTEXT);
    ormShare.find(new Source('own', { ...SERVER, user: 'admin' }), [own], CONTEXT);
    assert.equal(calls.length, 1);
  });

  test('[orm-t277] a shared connection is opened; an optional one that is down never fails the instance, a required one does', async () => {
    warnings();
    const plain = new Source('plain', SERVER);
    await ormShare.open(plain, 'sql', CONTEXT);
    assert.equal(plain.opened, 1);
    const down = new ServiceUnavailableError();
    for (const isRequired of [false, true]) {
      const source = new Source(isRequired ? 'needed' : 'spare', SERVER, undefined, down);
      vi.spyOn(connections, 'find').mockReturnValue({
        isRequired,
        ensureOpen: () => source.connect(),
      } as unknown as ReturnType<typeof connections.find>);
      const opening = ormShare.open(source, 'sql', CONTEXT);
      await (isRequired ? assert.rejects(opening, down) : assert.doesNotReject(opening));
      assert.equal(source.opened, 1);
    }
  });
});
