// samet-define:literal
const ITEMS = ['postgres', 'mysql', 'mssql', 'oracle', 'sqlite'] as const;
/** The databases whose column types the builder writes. */
export type TypeormDialect = (typeof ITEMS)[number];
/** Every value of `TypeormDialect`. */
export const TypeormDialectItems: readonly [TypeormDialect, ...TypeormDialect[]] = ITEMS;
