// leyyo-define:literal
const ITEMS = ['many-to-one', 'one-to-many', 'many-to-many', 'one-to-one'] as const;
/** The kind of a relation of the TypeORM and MikroORM decorators. */
export type OrmRelationKind = (typeof ITEMS)[number];
/** Every kind of relation. */
export const OrmRelationKindItems: readonly [OrmRelationKind, ...OrmRelationKind[]] = ITEMS;
