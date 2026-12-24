// A process that starts TypeORM with `migrationsRun` on a SQLite file (orm-t256, orm-t260).
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { Field } from '@leyyo/core';
import { OrmTypeorm, PrimaryKey, TypeormEntity, type typeorm } from '@leyyo/orm-typeorm';

@TypeormEntity('orm_typeorm_migrator_note')
class OrmTypeormMigratorNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

/** Slow enough for the other processes to look at the history while it runs. */
class OrmTypeormMigrator1766534400000 implements typeorm.MigrationInterface {
  async up(runner: typeorm.QueryRunner): Promise<void> {
    await runner.query('CREATE TABLE migrated (n INTEGER NOT NULL)');
    await sleep(500);
    await runner.query('INSERT INTO migrated (n) VALUES (1)');
  }

  down(): Promise<void> {
    return Promise.resolve();
  }
}

const [file = '', mode = 'all'] = process.argv.slice(2);
const item = OrmTypeorm.create()
  .configure('sqlite', { file })
  .entities(OrmTypeormMigratorNote)
  .native({
    migrations: [OrmTypeormMigrator1766534400000],
    migrationsRun: true,
    migrationsTransactionMode: mode as 'all' | 'each' | 'none',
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
