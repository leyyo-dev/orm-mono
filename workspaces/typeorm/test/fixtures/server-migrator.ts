// A process that starts TypeORM with `migrationsRun` on a database server (orm-t257 to orm-t259).
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { Field } from '@leyyo/core';
import { OrmTypeorm, PrimaryKey, TypeormEntity, type typeorm } from '@leyyo/orm-typeorm';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import { serverOf } from '../../../../test/support.ts';

@TypeormEntity('orm_typeorm_migrator_note')
class OrmTypeormMigratorNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

const [type = '', prefix = '', table = '', mode = 'all'] = process.argv.slice(2);

/** Slow enough for the other processes to look at the history while it runs. */
class OrmTypeormServer1766534400000 implements typeorm.MigrationInterface {
  async up(runner: typeorm.QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE ${table} (n INTEGER NOT NULL)`);
    await sleep(500);
    await runner.query(`INSERT INTO ${table} (n) VALUES (1)`);
  }

  down(): Promise<void> {
    return Promise.resolve();
  }
}

const item = OrmTypeorm.create()
  .configure(type as 'postgres', serverOf(prefix) as SqlPostgresOptions)
  .entities(OrmTypeormMigratorNote)
  .native({
    migrations: [OrmTypeormServer1766534400000],
    migrationsRun: true,
    migrationsTableName: `${table}_history`,
    migrationsTransactionMode: mode as 'all',
    // The migrations and the lock never wait for one connection.
    poolSize: 1,
  })
  .attach();
const go = once(process, 'message');
process.send?.('ready');
await go;
let answer = 'ok';
try {
  await item.resolve();
  await item.close();
} catch (e) {
  answer = String(e);
}
process.send?.(answer, () => {
  process.disconnect?.();
});
