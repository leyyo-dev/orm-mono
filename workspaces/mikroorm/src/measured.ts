import type { Dialect, Driver } from 'kysely';
import { ormMikroormMetrics } from './metrics.ts';

/** The first keywords of the queries measured by name; any other is `other`. */
const STATEMENTS = [
  'select',
  'insert',
  'update',
  'delete',
  'with',
  'create',
  'alter',
  'drop',
  'begin',
  'commit',
  'rollback',
];

/** The statement label of a query: its first keyword. */
const statementOf = (sql: string): string => {
  const keyword = /^\s*(\w+)/.exec(sql)?.[1]?.toLowerCase() ?? '';
  return STATEMENTS.includes(keyword) ? keyword : 'other';
};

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
 * connections time `executeQuery`. Everything else is the dialect's own.
 */
export function measuredDialect(dialect: Dialect, connection: string): Dialect {
  const measureDriver = (driver: Driver): Driver =>
    bound(driver, {
      acquireConnection: async () => {
        const opened = await driver.acquireConnection();
        return bound(opened, {
          executeQuery: async (query: Parameters<typeof opened.executeQuery>[0]) => {
            const startedAt = performance.now();
            const statement = statementOf(query.sql);
            try {
              const result = await opened.executeQuery(query);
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
      },
    });
  return bound(dialect, { createDriver: () => measureDriver(dialect.createDriver()) });
}
