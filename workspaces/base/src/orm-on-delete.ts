// leyyo-define:value-form -- the referential actions of SQL
// leyyo-define:literal
const ITEMS = ['CASCADE', 'SET NULL', 'RESTRICT', 'NO ACTION'] as const;
/**
 * What a row does when the row it refers to is deleted: the referential actions of SQL, in their
 * own form (the leyyo `lit.2.1`), as TypeORM and Sequelize take them; MikroORM gets them in lower
 * case.
 */
export type OrmOnDelete = (typeof ITEMS)[number];
/** Every referential action. */
export const OrmOnDeleteItems: readonly [OrmOnDelete, ...OrmOnDelete[]] = ITEMS;
