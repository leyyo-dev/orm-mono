// leyyo-define:literal
const ITEMS = ['string', 'number', 'bigint', 'uuid', 'object-id'] as const;
/**
 * How the ids of a model look, so `lookupsOf` asks the database only with ids its key can hold:
 * `number` an integer (`7`, `-3`), `bigint` an integer of any size, `uuid` a UUID, `object-id` a
 * MongoDB ObjectId (24 hex digits), `string` any text.
 */
export type OrmIdType = (typeof ITEMS)[number];
/** Every id type. */
export const OrmIdTypeItems: readonly [OrmIdType, ...OrmIdType[]] = ITEMS;
