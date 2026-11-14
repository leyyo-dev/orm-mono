// samet-define:literal
const ITEMS = ['belongs-to', 'has-one', 'has-many', 'belongs-to-many'] as const;
/** The kind of an association. */
export type SequelizeAssociationKind = (typeof ITEMS)[number];
/** Every value of `SequelizeAssociationKind`. */
export const SequelizeAssociationKindItems: readonly [
  SequelizeAssociationKind,
  ...SequelizeAssociationKind[],
] = ITEMS;
