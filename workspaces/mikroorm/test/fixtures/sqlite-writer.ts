// A process that raises a counter in a SQLite file with MikroORM (orm-t248).
import { Field } from '@leyyo/core';
import { MikroormEntity, OrmMikroorm, PrimaryKey } from '@leyyo/orm-mikroorm';
import { sqliteWriter } from '../../../../test/sqlite-writers.ts';

@MikroormEntity('orm_mikroorm_writer_note')
class OrmMikroormWriterNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

let item: OrmMikroorm;

await sqliteWriter({
  open: async (file) => {
    item = OrmMikroorm.create()
      .configure('sqlite', { file })
      .entities(OrmMikroormWriterNote)
      .attach();
    await item.resolve();
  },
  transaction: (work) =>
    item.fork().transactional((em) => {
      const run = (text: string): Promise<{ n: number }[]> =>
        em.getConnection().execute(text, [], 'all', em.getTransactionContext());
      return work({ read: run, write: run });
    }),
  close: () => item.close(),
});
