// A process that raises a counter in a SQLite file with Sequelize (orm-t250).
import { Field } from '@leyyo/core';
import { OrmSequelize, PrimaryKey, SequelizeModel } from '@leyyo/orm-sequelize';
import { sqliteWriter } from '../../../../test/sqlite-writers.ts';

@SequelizeModel('orm_sequelize_writer_note')
class OrmSequelizeWriterNote {
  @Field('leyyo.core.Integer')
  @PrimaryKey({ generated: 'increment' })
  id!: number;
}

let item: OrmSequelize;

await sqliteWriter({
  open: async (file) => {
    item = OrmSequelize.create()
      .configure('sqlite', { file })
      .models(OrmSequelizeWriterNote)
      .attach();
    await item.resolve();
  },
  transaction: (work) =>
    item.native.transaction((transaction) =>
      work({
        read: async (text) => {
          const [rows] = await item.native.query(text, { transaction });
          return rows as { n: number }[];
        },
        write: (text) => item.native.query(text, { transaction }),
      }),
    ),
  close: () => item.close(),
});
