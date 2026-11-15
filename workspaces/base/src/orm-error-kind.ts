// samet-define:literal
const ITEMS = ['duplicate', 'integrity', 'deadlock', 'unavailable', 'timeout'] as const;
/**
 * What a database error of an ORM is, for the error class it maps to: a taken unique key, a
 * foreign key, not-null or check failure, a deadlock or serialization failure, a lost or
 * unreachable connection, a timeout.
 */
export type OrmErrorKind = (typeof ITEMS)[number];
/** Every kind of database error. */
export const OrmErrorKindItems: readonly [OrmErrorKind, ...OrmErrorKind[]] = ITEMS;
