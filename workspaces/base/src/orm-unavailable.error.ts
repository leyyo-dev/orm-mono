import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/**
 * An instance of an ORM adapter is down: its connection could not be opened, and its setup said
 * `.optional()`; the application started without it and tries it again in the background (503).
 * Params: `kind` (the adapter, e.g. `typeorm`), `name` (the instance), `op` (`down`).
 */
@ErrorDef({
  message: 'The {{kind}} instance {{name}} is unavailable ({{op}})',
  fqn: 'leyyo.orm.OrmUnavailableError',
})
export class OrmUnavailableError extends ServiceUnavailableError {}
