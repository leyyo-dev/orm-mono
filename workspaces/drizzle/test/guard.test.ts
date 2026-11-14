import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/orm-drizzle', () => import('@leyyo/orm-drizzle'));
