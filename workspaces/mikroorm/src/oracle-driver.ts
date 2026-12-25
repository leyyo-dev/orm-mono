import { OracleDriver } from '@mikro-orm/oracledb';
import * as leyyoSql from '@leyyo/sql';
import { ormOracleStall } from '@leyyo/orm';

/** What is used of MikroORM's Oracle connection; it keeps its pool to itself. */
interface OracleConnection {
  createKyselyDialect(overrides: object): Promise<unknown>;
  readonly oraclePool?: object;
}

/**
 * MikroORM's Oracle driver whose pool holds every call to `timeoutMs`, also one whose session does
 * not answer the break of its `callTimeout` (`ormOracleStall`).
 */
export function limitedOracleDriver(timeoutMs: number, database: string): typeof OracleDriver {
  return class LeyyoOracleDriver extends OracleDriver {
    constructor(...args: ConstructorParameters<typeof OracleDriver>) {
      super(...args);
      const connection = this.connection as unknown as OracleConnection;
      const make = connection.createKyselyDialect.bind(connection);
      connection.createKyselyDialect = async (overrides) => {
        const dialect = await make(overrides);
        if (connection.oraclePool !== undefined) {
          ormOracleStall.watchPool(
            connection.oraclePool,
            timeoutMs,
            () => new leyyoSql.SqlTimeoutError({ database, op: 'execute', timeoutMs }),
          );
        }
        return dialect;
      };
    }
  };
}
