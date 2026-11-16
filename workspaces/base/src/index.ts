import './guard.ts';
import './literals.ts';
import type {
  HealthCheckSpec,
  MetricBackend,
  MetricCounter,
  MetricHistogram,
  MetricSpec,
} from '@leyyo/core';

export {
  createOrmPool,
  ORM_CLOSE_TIMEOUT_MS,
  ORM_DEFAULT_NAME,
  type OrmItem,
  type OrmPool,
  type OrmPoolLeyyo,
} from './pool.ts';
export { OrmSetup } from './setup.ts';
export { createOrmOpening, type OrmOpening } from './opening.ts';
export { OrmUnavailableError } from './orm-unavailable.error.ts';
export { OrmMetricsImpl, type OrmMetricNames, type OrmMetrics } from './metrics.ts';

/**
 * @deprecated The adapters create their metrics through `metricFactory` of `@leyyo/core`; use
 * `MetricSpec` of `@leyyo/core`. This alias goes away in the next release.
 */
export type OrmMetricConfig = MetricSpec;

/**
 * @deprecated The adapters create their metrics through `metricFactory` of `@leyyo/core`; use
 * `MetricCounter` of `@leyyo/core`. This alias goes away in the next release.
 */
export type OrmMetricCounter = MetricCounter;

/**
 * @deprecated The adapters create their metrics through `metricFactory` of `@leyyo/core` and take
 * no factory any more; use `MetricBackend` of `@leyyo/core`. This alias goes away in the next
 * release.
 */
export type OrmMetricFactory = MetricBackend;

/**
 * @deprecated The adapters create their metrics through `metricFactory` of `@leyyo/core`; use
 * `MetricHistogram` of `@leyyo/core`. This alias goes away in the next release.
 */
export type OrmMetricHistogram = MetricHistogram;
export { OrmIdTypeItems, type OrmIdType } from './orm-id-type.ts';
export { OrmResultItems, type OrmResult } from './orm-result.ts';
export {
  ormModel,
  type OrmFieldLimits,
  type OrmFieldModel,
  type OrmModelReader,
  type OrmValueModel,
} from './model.ts';
export { ormShare, type OrmShare, type OrmShareable, type OrmShareContext } from './share.ts';
export {
  InPair,
  ormMeta,
  Search,
  SearchIndex,
  type OrmMeta,
  type OrmSearchField,
  type OrmSearchOptions,
} from './decorators.ts';
export {
  OrmListing,
  type OrmListingModel,
  type OrmListingSearchField,
  type OrmPage,
  type OrmPairRequest,
  type OrmRows,
} from './listing.ts';
export { ormSearchEngines, type OrmSearchEngines, type OrmSearchRef } from './search.ts';
export { ormInfra, type OrmInfraTarget, type OrmInfraTool } from './infra.ts';

/**
 * @deprecated The hosts register their checks with `healthChecks` and the metrics are created
 * through `metricFactory` of `@leyyo/core`; nothing takes this shape any more. This type goes away
 * in the next release.
 */
export interface OrmInfra {
  /** A metrics package. */
  readonly metrics: MetricBackend;
  /** A health package. */
  readonly health: { register(check: HealthCheckSpec): void };
}
export { OrmFieldKindItems, type OrmFieldKind } from './orm-field-kind.ts';
export { OrmOnDeleteItems, type OrmOnDelete } from './orm-on-delete.ts';
export { OrmRelationKindItems, type OrmRelationKind } from './orm-relation-kind.ts';
export {
  ormRelational,
  type OrmEntityOptions,
  type OrmIndexOptions,
  type OrmPrimaryKeyOptions,
  type OrmRelation,
  type OrmRelationalDecorators,
  type OrmRelationalMeta,
  type OrmRelationalNames,
  type OrmRelationalTool,
  type OrmRelationOptions,
} from './relational.ts';
export {
  ormInject,
  type OrmAccessorDecorator,
  type OrmInjectFactory,
  type OrmInjectOptions,
  type OrmInjectTool,
} from './inject.ts';
export { ormHost, type OrmHostTool } from './host.ts';
export {
  ormSqlType,
  type OrmSqlDriver,
  type OrmSqlTypeAsker,
  type OrmSqlTypeEntry,
  type OrmSqlTypeTool,
} from './sql-type.ts';
export { OrmErrorKindItems, type OrmErrorKind } from './orm-error-kind.ts';
export {
  ormErrorMapper,
  type OrmErrorClass,
  type OrmErrorClasses,
  type OrmErrorDatabase,
  type OrmErrorMapper,
} from './error-mapper.ts';
