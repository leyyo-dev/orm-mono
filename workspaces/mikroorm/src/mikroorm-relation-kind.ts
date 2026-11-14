// samet-define:literal
const ITEMS = ['many-to-one', 'one-to-many', 'many-to-many', 'one-to-one'] as const;
/** The kind of a relation. */
export type MikroormRelationKind = (typeof ITEMS)[number];
/** Every value of `MikroormRelationKind`. */
export const MikroormRelationKindItems: readonly [MikroormRelationKind, ...MikroormRelationKind[]] =
  ITEMS;
