import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Field, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  MikroormEntity,
  mikroorms,
  OrmMikroorm,
  OrmMikroormHost,
  PrimaryKey,
} from '@leyyo/orm-mikroorm';

@MikroormEntity('orm_mikroorm_transport_note')
class OrmMikroormTransportNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

/** The byte of the ENCRYPTION option of a TDS PRELOGIN packet, by its name (MS-TDS 2.2.6.5). */
const ENCRYPTIONS = ['off', 'on', 'not-supported', 'required'];

/**
 * A server that reads the first packet of a SQL Server client (PRELOGIN), notes what it says about
 * encryption and hangs up.
 */
class FakeTds {
  /** What each connection said about encryption. */
  readonly encryptions: (string | undefined)[] = [];
  private readonly _server: Server = createServer((socket: Socket) => {
    socket.on('error', () => undefined);
    socket.once('data', (packet) => {
      this.encryptions.push(
        this._encryptionOf(Buffer.isBuffer(packet) ? packet : Buffer.from(packet)),
      );
      socket.destroy();
    });
  });

  async listen(): Promise<number> {
    await new Promise<void>((resolve) => this._server.listen(0, '127.0.0.1', resolve));
    return (this._server.address() as AddressInfo).port;
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this._server.close(() => {
        resolve();
      });
    });
  }

  /** The options follow the header of 8 bytes: token, offset and length, up to the token 0xff. */
  private _encryptionOf(packet: Buffer): string | undefined {
    const body = packet.subarray(8);
    for (let at = 0; body[at] !== 0xff && at + 5 <= body.length; at += 5) {
      if (body[at] === 0x01) {
        return ENCRYPTIONS[body[body.readUInt16BE(at + 1)] ?? -1];
      }
    }
    return undefined;
  }
}

let server: FakeTds | undefined;

afterEach(async () => {
  await mikroorms.$leyyo.close(1000);
  mikroorms.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
  await server?.close();
  server = undefined;
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

const OFF = { host: 'db.invalid', database: 'shop', user: 'app', password: 'secret' };

/** Attaches an instance of `type` with `options`. */
function attach(type: 'mssql' | 'oracle', options: object, name?: string): OrmMikroorm {
  return OrmMikroorm.create(name)
    .configure(type, { ...OFF, ...options })
    .entities(OrmMikroormTransportNote)
    .attach();
}

/** What the PRELOGIN of an `mssql` instance with these options says about encryption. */
async function encryptionOf(options: object): Promise<string | undefined> {
  server = new FakeTds();
  const port = await server.listen();
  const orm = attach('mssql', {
    host: '127.0.0.1',
    port,
    connectTimeoutMs: 1000,
    pool: { acquireTimeoutMs: 1000 },
    ...options,
  });
  await assert.rejects(async () => {
    await orm.resolve();
    await orm.ping();
  });
  return server.encryptions[0];
}

describe('the TLS of the pools MikroORM opens itself', () => {
  test('[orm-t261] ssl: true reaches SQL Server: the PRELOGIN packet asks for encryption', async () => {
    load('test');
    assert.equal(await encryptionOf({ ssl: true }), 'on');
  });

  test('[orm-t262] on loopback without ssl the PRELOGIN packet stays as it was: no encryption', async () => {
    load('test');
    assert.equal(await encryptionOf({}), 'not-supported');
  });

  test('[orm-t263] off loopback no TLS is refused at attach in production; the defaults go', () => {
    load('production');
    for (const type of ['mssql', 'oracle'] as const) {
      assert.equal(
        testTool.codeOf(() => {
          attach(type, { ssl: false });
        }),
        'leyyo.core.transport.refused',
        type,
      );
      mikroorms.$testReset();
      attach(type, {}, `${type}-default`);
      attach(type, { ssl: true }, `${type}-on`);
      attach(type, { host: 'localhost' }, `${type}-loopback`);
    }
    testMatch.same(transportPolicy.exceptions(), []);
    attach('mssql', { ssl: false, insecure: { reason: 'a closed network' } }, 'reports');
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'mssql', name: 'reports', tls: 'none', reason: 'a closed network' },
    ]);
  });

  test('[orm-t264] the settings of the config are checked when the instance opens', async () => {
    load('production', {
      SQL_MSSQL_HOST: 'db.invalid',
      SQL_MSSQL_DATABASE: 'shop',
      SQL_MSSQL_USER: 'app',
      SQL_MSSQL_PASSWORD: 'secret',
      SQL_MSSQL_SSL: 'false',
    });
    OrmMikroorm.create().configure('mssql').entities(OrmMikroormTransportNote).attach();
    const error = await testTool.rejectionOf(new OrmMikroormHost().resolve());
    testMatch.error({ code: 'leyyo.core.transport.refused' })(error);
  });
});
