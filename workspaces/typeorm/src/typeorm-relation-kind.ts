// samet-define:literal
const ITEMS = ['many-to-one', 'one-to-many', 'many-to-many', 'one-to-one'] as const;
/** The kind of a relation. */
export type TypeormRelationKind = (typeof ITEMS)[number];
/** Every value of `TypeormRelationKind`. */
export const TypeormRelationKindItems: readonly [TypeormRelationKind, ...TypeormRelationKind[]] =
  ITEMS;
