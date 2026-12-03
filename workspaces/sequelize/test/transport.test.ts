import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Field, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  OrmSequelize,
  OrmSequelizeHost,
  PrimaryKey,
  SequelizeModel,
  sequelizes,
} from '@leyyo/orm-sequelize';

@SequelizeModel('orm_sequelize_transport_note')
class OrmSequelizeTransportNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

afterEach(() => {
  sequelizes.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

const OFF = { host: 'db.invalid', database: 'shop', user: 'app', password: 'secret' };

/** Attaches an instance of `type` with `options` and `native`. */
function attach(
  type: 'postgres' | 'mysql' | 'mssql' | 'oracle',
  options: object,
  native: object = {},
  name?: string,
): void {
  OrmSequelize.create(name)
    .configure(type, { ...OFF, ...options })
    .models(OrmSequelizeTransportNote)
    .native(native)
    .attach();
}

describe('transport policy (common-1660)', () => {
  test('[orm-t207] off loopback no TLS or an unchecked certificate is refused at attach in production; the defaults go', () => {
    load('production');
    for (const [type, options, native] of [
      ['postgres', { ssl: false }, {}],
      ['postgres', {}, { dialectOptions: { ssl: { rejectUnauthorized: false } } }],
      ['mysql', { ssl: false }, {}],
      ['mysql', { ssl: true }, { dialectOptions: { ssl: { rejectUnauthorized: false } } }],
      ['mssql', { ssl: false }, {}],
      ['mssql', {}, { dialectOptions: { options: { trustServerCertificate: true } } }],
      ['oracle', { ssl: false }, {}],
    ] as const) {
      assert.equal(
        testTool.codeOf(() => {
          attach(type, options, native);
        }),
        'leyyo.core.transport.refused',
        `${type} ${JSON.stringify(options)} ${JSON.stringify(native)}`,
      );
      sequelizes.$testReset();
    }
    for (const type of ['postgres', 'mysql', 'mssql', 'oracle'] as const) {
      attach(type, {}, {}, type);
    }
    attach('mysql', {}, { dialectOptions: { ssl: { ca: 'a private CA' } } }, 'own-ca');
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[orm-t208] an exception with a reason is accepted in production, from the options or SQL_POSTGRES_INSECURE_REASON', async () => {
    load('production', {
      SQL_POSTGRES_HOST: 'db.invalid',
      SQL_POSTGRES_DATABASE: 'shop',
      SQL_POSTGRES_USER: 'app',
      SQL_POSTGRES_SSL: 'false',
      SQL_POSTGRES_CONNECT_TIMEOUT_MS: '500',
      SQL_POSTGRES_INSECURE_REASON: 'mTLS by the mesh',
    });
    OrmSequelize.create().configure('postgres').models(OrmSequelizeTransportNote).attach();
    await assert.rejects(new OrmSequelizeHost().resolve());
    attach('mssql', { ssl: false, insecure: { reason: 'a closed network' } }, {}, 'reports');
    testMatch.like(transportPolicy.exceptions(), [
      {
        kind: 'postgres',
        name: 'main',
        address: 'db.invalid',
        tls: 'none',
        reason: 'mTLS by the mesh',
      },
      { kind: 'mssql', name: 'reports', tls: 'none', reason: 'a closed network' },
    ]);
    assert.equal(
      testTool.codeOf(() => {
        attach('mysql', { ssl: false, insecure: { reason: '' } }, {}, 'blank');
      }),
      'leyyo.core.transport.no-reason',
    );
  });

  test('[orm-t209] on loopback nothing changes: no TLS setting is refused or listed', () => {
    load('production');
    for (const type of ['postgres', 'mysql', 'mssql', 'oracle'] as const) {
      attach(type, { host: '127.0.0.1', ssl: false }, {}, `${type}-off`);
      attach(type, { host: 'localhost' }, {}, `${type}-default`);
    }
    testMatch.same(transportPolicy.exceptions(), []);
  });
});
