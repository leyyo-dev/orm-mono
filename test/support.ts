// Helpers the tests of every workspace share; each test file imports what it needs.
import type { OrmMetricFactory } from '@leyyo/orm';

/** A metric factory that keeps every count and observation as `name label=value,...`. */
export function metricsRecorder(): {
  factory: OrmMetricFactory;
  counted: string[];
  observed: string[];
} {
  const counted: string[] = [];
  const observed: string[] = [];
  const key = (name: string, labels: Readonly<Record<string, string>>): string =>
    `${name} ${Object.entries(labels)
      .map(([k, v]) => `${k}=${v}`)
      .join(',')}`;
  return {
    counted,
    observed,
    factory: {
      createCounter: (c) => ({ inc: (labels) => counted.push(key(c.name, labels)) }),
      createHistogram: (c) => ({ observe: (labels) => observed.push(key(c.name, labels)) }),
    },
  };
}

/** The options of a SQL server from the keys of its driver's config: `SQL_MYSQL_HOST`, ... */
export function serverOf(prefix: string): object {
  const env = process.env;
  return {
    host: env[`${prefix}_HOST`] ?? '',
    port: Number(env[`${prefix}_PORT`]),
    database: env[`${prefix}_DATABASE`] ?? '',
    user: env[`${prefix}_USER`] ?? '',
    password: env[`${prefix}_PASSWORD`],
  };
}
