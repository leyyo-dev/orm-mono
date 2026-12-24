// A process that raises a counter in a SQLite file with TypeORM (orm-t251).
import { Field } from '@leyyo/core';
import { OrmTypeorm, PrimaryKey, TypeormEntity } from '@leyyo/orm-typeorm';
import { sqliteWriter } from '../../../../test/sqlite-writers.ts';

@TypeormEntity('orm_typeorm_writer_note')
class OrmTypeormWriterNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

let item: OrmTypeorm;

await sqliteWriter({
  open: async (file) => {
    item = OrmTypeorm.create()
      .configure('sqlite', { file })
      .entities(OrmTypeormWriterNote)
      .attach();
    await item.resolve();
  },
  transaction: (work) =>
    item.native.transaction((manager) => {
      const run = (text: string): Promise<{ n: number }[]> => manager.query(text);
      return work({ read: run, write: run });
    }),
  close: () => item.close(),
});
