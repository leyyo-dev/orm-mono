// samet-define:literal
const ITEMS = ['ok', 'error'] as const;
/** How an operation of an ORM ended, as its metrics count it. */
export type OrmResult = (typeof ITEMS)[number];
/** Every way an operation ends. */
export const OrmResultItems: readonly [OrmResult, ...OrmResult[]] = ITEMS;
