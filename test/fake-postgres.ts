import { createServer, type AddressInfo, type Socket } from 'node:net';
import { testTool } from '@leyyo/core/testing';

/** The text of a statement the fake server never answers. */
export const SILENT_SQL = `SELECT 'leyyo-silent'`;

/** The text of a statement the fake servers answer after `SLOW_MS`. */
export const SLOW_SQL = `SELECT 'leyyo-slow'`;
/** How long the answer to `SLOW_SQL` takes. */
export const SLOW_MS = 900;

/** A server that speaks just enough PostgreSQL for `pg`: every statement succeeds without rows. */
export interface FakePostgres {
  /** The options of `@leyyo/sql-postgres` that reach it, with one connection in the pool. */
  readonly options: {
    readonly host: string;
    readonly port: number;
    readonly user: string;
    readonly password: string;
    readonly database: string;
    readonly ssl: false;
    readonly connectTimeoutMs: number;
    readonly pool: { readonly max: number; readonly acquireTimeoutMs: number };
  };
  /** While `true` the server takes connections and answers nothing, as a frozen host. */
  isFrozen: boolean;
  /** How many connections are open. */
  readonly open: number;
  close(): Promise<void>;
}

const message = (type: string, body: Buffer = Buffer.alloc(0)): Buffer => {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const text = (value: string): Buffer => Buffer.from(`${value}\0`);
const READY = message('Z', Buffer.from('I'));
const DONE = message('C', text('SELECT 0'));
const NO_FIELDS = message('T', Buffer.alloc(2));
/** The functions answered with a row, which TypeORM reads as it connects. */
const ROWS = { version: 'PostgreSQL 17.0', current_schema: 'public', current_database: 'leyyo' };
const rowOf = (name: string, given: string): Buffer => {
  const value = Buffer.from(given);
  const field = Buffer.alloc(18);
  field.writeInt32BE(25, 6);
  field.writeInt16BE(-1, 10);
  const sizes = Buffer.alloc(6);
  sizes.writeInt16BE(1, 0);
  sizes.writeInt32BE(value.length, 2);
  return Buffer.concat([
    message('T', Buffer.concat([Buffer.from([0, 1]), text(name), field])),
    message('D', Buffer.concat([sizes, value])),
  ]);
};
const HELLO = Buffer.concat([
  message('R', Buffer.alloc(4)),
  message('S', Buffer.concat([text('server_version'), text('17.0')])),
  message('S', Buffer.concat([text('client_encoding'), text('UTF8')])),
  READY,
]);

/** Starts a fake server on a free port. */
export async function fakePostgres(): Promise<FakePostgres> {
  const sockets = new Set<Socket>();
  const state = { isFrozen: false };
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    if (state.isFrozen) {
      return;
    }
    let rest = Buffer.alloc(0);
    let isStarted = false;
    let isSilent = false;
    const answer = (type: string, body: Buffer): void => {
      isSilent ||= body.includes('leyyo-silent');
      if (isSilent) {
        return;
      }
      const known = Object.entries(ROWS).find(([name]) => body.includes(`${name}()`));
      if (type === 'Q' && known !== undefined) {
        socket.write(Buffer.concat([rowOf(...known), message('C', text('SELECT 1')), READY]));
      } else if (type === 'Q') {
        // One answer per statement of a simple query, as the server gives them.
        const count = body
          .toString()
          .split(';')
          .filter((i) => i.replace('\0', '').trim() !== '').length;
        const answers = Array.from({ length: count }, () => Buffer.concat([NO_FIELDS, DONE]));
        setTimeout(
          () => {
            socket.write(Buffer.concat([...answers, READY]));
          },
          body.includes('leyyo-slow') ? SLOW_MS : 0,
        );
      } else if (type === 'S') {
        socket.write(READY);
      } else {
        const replies: Record<string, Buffer> = {
          P: message('1'),
          B: message('2'),
          D: NO_FIELDS,
          E: DONE,
        };
        socket.write(replies[type] ?? Buffer.alloc(0));
      }
    };
    socket.on('data', (chunk: Buffer) => {
      rest = Buffer.concat([rest, chunk]);
      for (;;) {
        const offset = isStarted ? 1 : 0;
        if (rest.length < offset + 4 || rest.length < offset + rest.readInt32BE(offset)) {
          return;
        }
        const end = offset + rest.readInt32BE(offset);
        const type = rest.toString('latin1', 0, offset);
        const body = rest.subarray(offset + 4, end);
        rest = rest.subarray(end);
        if (isStarted) {
          answer(type, body);
        } else {
          isStarted = true;
          socket.write(HELLO);
        }
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    options: {
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      user: 'leyyo',
      password: 'leyyo',
      database: 'leyyo',
      ssl: false,
      connectTimeoutMs: 3_000,
      pool: { max: 1, acquireTimeoutMs: 3_000 },
    },
    get isFrozen(): boolean {
      return state.isFrozen;
    },
    set isFrozen(value: boolean) {
      state.isFrozen = value;
    },
    get open(): number {
      return sockets.size;
    },
    close: async () => {
      const closed = new Promise((resolve) => {
        server.close(resolve);
      });
      for (const socket of sockets) {
        socket.destroy();
      }
      await closed;
    },
  };
}

/**
 * Gives an opening up by its signal while the server is frozen; answers how long the opening took
 * to fail. The next one then has to open and answer `next`, as if the first had never run.
 */
export async function abortedOpen(
  server: { isFrozen: boolean; readonly open: number },
  item: { resolve(signal?: AbortSignal): Promise<void> },
  next: () => Promise<unknown>,
): Promise<number> {
  server.isFrozen = true;
  const controller = new AbortController();
  const startedAt = Date.now();
  const opening = testTool.rejectionOf(item.resolve(controller.signal));
  await testTool.settle(100);
  controller.abort();
  await opening;
  const tookMs = Date.now() - startedAt;
  server.isFrozen = false;
  await item.resolve();
  await next();
  return tookMs;
}

/**
 * Runs a transaction whose statement the server never answers, then `next`, which would hang on the
 * same client; answers how long the transaction took to fail (a ROLLBACK that waits behind the lost
 * statement doubles it) and how many connections are open at the end.
 */
export async function silentTransaction(
  server: { readonly open: number },
  transaction: () => Promise<unknown>,
  next: () => Promise<unknown>,
): Promise<{ tookMs: number; open: number }> {
  const startedAt = Date.now();
  await testTool.rejectionOf(transaction());
  const tookMs = Date.now() - startedAt;
  await next();
  // One that stops the lost statement (`KILL` of MySQL) closes by itself.
  for (let tries = 0; server.open > 1 && tries < 20; tries++) {
    await testTool.settle(50);
  }
  return { tookMs, open: server.open };
}

/** Gives every client of a `pg` pool a `query_timeout`, as a newer `@leyyo/sql-postgres` does. */
export function limitQueries(pool: object, limitMs: number): void {
  interface Client {
    connectionParameters: { query_timeout?: number };
  }
  const events = pool as { on(event: 'acquire', listener: (client: Client) => void): void };
  events.on('acquire', (client) => {
    client.connectionParameters.query_timeout = limitMs;
  });
}
