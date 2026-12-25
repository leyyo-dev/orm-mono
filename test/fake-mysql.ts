import type { AddressInfo, Server, Socket } from 'node:net';
import mysql from 'mysql2';
import { SLOW_MS } from './fake-postgres.ts';

/** A MySQL server in the process: every statement succeeds, those of `SILENT_SQL` get no answer,
 * those of `SLOW_SQL` a late one. */
export interface FakeMysql {
  /** The options of `@leyyo/sql-mysql` that reach it, with one connection in the pool. */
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
  /** How many connections are open. */
  readonly open: number;
  /** The statements it got, in order. */
  readonly statements: readonly string[];
  close(): Promise<void>;
}

/** What the fake uses of a connection of mysql2's server, which its types leave out. */
interface ServerConnection {
  readonly stream: Socket;
  on(event: 'query' | 'stmt_prepare', listener: (sql: string) => void): void;
  on(event: 'stmt_execute', listener: (id: number) => void): void;
  on(event: 'error' | 'packet', listener: () => void): void;
  serverHandshake(options: object): void;
  writeTextResult(rows: object[], columns: object[], isBinary?: boolean): void;
  writeOk(): void;
  sequenceId: number;
}

/** `VARCHAR` of the protocol. */
const VARCHAR = 253;
/** UTF-8 of the protocol (utf8mb4_general_ci). */
const UTF8 = 45;

/** Starts a fake server on a free port. */
export async function fakeMysql(): Promise<FakeMysql> {
  const sockets = new Set<Socket>();
  const statements: string[] = [];
  let lastId = 0;
  const server = mysql.createServer((given) => {
    const connection = given as unknown as ServerConnection;
    const { stream } = connection;
    sockets.add(stream);
    lastId += 1;
    const connectionId = lastId;
    stream.on('close', () => sockets.delete(stream));
    connection.on('error', () => undefined);
    connection.serverHandshake({
      protocolVersion: 10,
      serverVersion: '8.4.0',
      connectionId,
      statusFlags: 2,
      characterSet: UTF8,
      // The client's own, without TLS, compression and the newer ways to end a result.
      capabilityFlags: 0x00_08_f7_df & ~0x20 & ~0x800,
      authCallback: (_params: unknown, done: (e: null) => void) => {
        done(null);
        // The commands count their packets from 0 again; the server of mysql2 does not.
        connection.sequenceId = 0;
      },
    });
    // Commands without a listener here (the close of a prepared statement) are ignored.
    connection.on('packet', () => undefined);
    const prepared: string[] = [];
    const answer = (sql: string, isBinary = false): void => {
      if (/^\s*select|^\s*show/i.test(sql)) {
        // The process list has the thread it is asked for and the one that asks.
        const asked = /p\.ID IN \((\d+),/.exec(sql)?.[1];
        const thread = { user: 'leyyo', command: 'Query', seconds: '60', pool: null };
        const rows =
          asked === undefined
            ? [/version/i.test(sql) ? { version: '8.4.0' } : { value: '1' }]
            : [asked, String(connectionId)].map((id) => ({
                id,
                ...thread,
                asker: String(connectionId),
              }));
        connection.writeTextResult(
          rows,
          Object.keys(rows[0] ?? {}).map((name) => ({
            catalog: 'def',
            schema: '',
            table: '',
            orgTable: '',
            name,
            orgName: name,
            characterSet: UTF8,
            columnLength: 100,
            columnType: VARCHAR,
            flags: 0,
            decimals: 0,
          })),
          isBinary,
        );
      } else {
        connection.writeOk();
      }
      connection.sequenceId = 0;
    };
    const take = (sql: string): void => {
      statements.push(sql);
      if (sql.includes('leyyo-slow')) {
        setTimeout(answer, SLOW_MS, sql);
      } else if (!sql.includes('leyyo-silent')) {
        answer(sql);
      }
    };
    connection.on('query', take);
    connection.on('stmt_prepare', (sql) => {
      // mysql2 takes a plain `SET` for one.
      if (/^\s*set\b/i.test(sql)) {
        take(sql);
        return;
      }
      statements.push(sql);
      if (sql.includes('leyyo-silent')) {
        return;
      }
      // The answer of a statement without parameters; its columns come with the rows.
      const reply = Buffer.alloc(16);
      reply.writeUInt32LE(12 | (connection.sequenceId << 24));
      reply.writeUInt32LE(prepared.push(sql), 5);
      stream.write(reply);
      connection.sequenceId = 0;
    });
    connection.on('stmt_execute', (id) => {
      answer(prepared[id - 1] ?? '', true);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0);
    (server as unknown as { _server: Server })._server.once('listening', resolve);
  });
  const port = ((server as unknown as { _server: Server })._server.address() as AddressInfo).port;
  return {
    options: {
      host: '127.0.0.1',
      port,
      user: 'leyyo',
      password: 'leyyo',
      database: 'leyyo',
      ssl: false,
      connectTimeoutMs: 3_000,
      pool: { max: 1, acquireTimeoutMs: 3_000 },
    },
    get open(): number {
      return sockets.size;
    },
    statements,
    close: async () => {
      const closed = new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      for (const socket of sockets) {
        socket.destroy();
      }
      await closed;
    },
  };
}
