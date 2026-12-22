import type { LogContext, Logger, LoggerOptions } from '@mikro-orm/core';
import type { DatabaseConnection, Dialect, Driver } from 'kysely';
import { ormMikroormMetrics } from './metrics.ts';
import { OrmMetricsImpl } from '@leyyo/orm';

/** An object whose methods run on the object itself, so private fields stay reachable. */
const bound = <T extends object>(target: T, override: Partial<Record<keyof T, unknown>>): T =>
  new Proxy(target, {
    get(t, key) {
      if (key in override) {
        return override[key as keyof T];
      }
      const value: unknown = Reflect.get(t, key, t);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(t) : value;
    },
  });

/**
 * The dialect with every query handed to `ormMikroormMetrics`, by its first keyword: its driver's
 * connections time `executeQuery`, and are given back to the driver as it opened them. Everything
 * else is the dialect's own.
 */
export function measuredDialect(dialect: Dialect, connection: string): Dialect {
  // Kysely gives the measured connection back; the driver knows only the one it opened (the
  // SQLite lease of @leyyo/sql-kysely gives the connection back by it).
  const openedOf = new WeakMap<object, DatabaseConnection>();
  const opened = (measured: DatabaseConnection): DatabaseConnection =>
    openedOf.get(measured) ?? measured;
  // The driver gets its own connection back in every call that takes one, also the transaction
  // calls: a driver that tells its connections apart (the joining driver of @leyyo/sql-kysely,
  // which knows the one it borrowed from an open transaction) would not know the measured one.
  const transactionsOf = (driver: Driver): Partial<Driver> => ({
    beginTransaction: (measured, settings) => driver.beginTransaction(opened(measured), settings),
    commitTransaction: (measured) => driver.commitTransaction(opened(measured)),
    rollbackTransaction: (measured) => driver.rollbackTransaction(opened(measured)),
    ...(driver.savepoint === undefined
      ? {}
      : {
          savepoint: (measured, name, compile) =>
            driver.savepoint?.(opened(measured), name, compile) ?? Promise.resolve(),
        }),
    ...(driver.rollbackToSavepoint === undefined
      ? {}
      : {
          rollbackToSavepoint: (measured, name, compile) =>
            driver.rollbackToSavepoint?.(opened(measured), name, compile) ?? Promise.resolve(),
        }),
    ...(driver.releaseSavepoint === undefined
      ? {}
      : {
          releaseSavepoint: (measured, name, compile) =>
            driver.releaseSavepoint?.(opened(measured), name, compile) ?? Promise.resolve(),
        }),
  });
  const measureDriver = (driver: Driver): Driver =>
    bound(driver, {
      ...transactionsOf(driver),
      releaseConnection: (measured: DatabaseConnection) =>
        driver.releaseConnection(opened(measured)),
      acquireConnection: async () => {
        const own = await driver.acquireConnection();
        const measured = bound(own, {
          executeQuery: async (query: Parameters<typeof own.executeQuery>[0]) => {
            const startedAt = performance.now();
            const statement = OrmMetricsImpl.statementOf(query.sql);
            try {
              const result = await own.executeQuery(query);
              ormMikroormMetrics.executed(
                connection,
                statement,
                'ok',
                (performance.now() - startedAt) / 1000,
              );
              return result;
            } catch (e) {
              ormMikroormMetrics.executed(
                connection,
                statement,
                'error',
                (performance.now() - startedAt) / 1000,
              );
              throw e;
            }
          },
        });
        openedOf.set(measured, own);
        return measured;
      },
    });
  return bound(dialect, { createDriver: () => measureDriver(dialect.createDriver()) });
}

/**
 * A logger factory of MikroORM whose loggers hand every query to `ormMikroormMetrics`, for a type
 * whose MikroORM driver opens its own pool (`mssql`, `oracle`), where no dialect of leyyo sees the queries.
 * MikroORM gives every query to `logQuery` of its logger, with its time (`took`, in whole
 * milliseconds) and `level: 'error'` when it failed, whether its debug mode logs it or not; the
 * logger of `factory` still logs it as before. The entries of the slow query log (`slow-query`)
 * are not counted again.
 */
export function measuredLoggerFactory(
  factory: (options: LoggerOptions) => Logger,
  connection: string,
): (options: LoggerOptions) => Logger {
  return (options) => {
    const logger = factory(options);
    return bound(logger, {
      logQuery: (context: LogContext) => {
        if ((context.namespace ?? 'query') === 'query' && context.took !== undefined) {
          ormMikroormMetrics.executed(
            connection,
            OrmMetricsImpl.statementOf(context.query ?? ''),
            context.level === 'error' ? 'error' : 'ok',
            context.took / 1000,
          );
        }
        logger.logQuery(context);
      },
    });
  };
}
