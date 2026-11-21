// leyyo-define:literal
const ITEMS = [
  'string',
  'number',
  'integer',
  'bigint',
  'boolean',
  'date',
  'object',
  'array',
  'map',
  'embedded',
  'unknown',
] as const;
/** What a field holds, in the words every ORM understands. */
export type OrmFieldKind = (typeof ITEMS)[number];
/** Every value of `OrmFieldKind`. */
export const OrmFieldKindItems: readonly [OrmFieldKind, ...OrmFieldKind[]] = ITEMS;
