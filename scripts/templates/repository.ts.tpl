import { asc, eq } from 'drizzle-orm';

import { __SINGULAR_CAMEL__Schema } from '@taskoid/domain';
import type { __SINGULAR_PASCAL__Repository } from '#core/index.js';

import type { Db } from './client.js';
import { __PLURAL_CAMEL__ } from './schema.js';

export const create__SINGULAR_PASCAL__Repository = (db: Db): __SINGULAR_PASCAL__Repository => ({
  listByTenant: async (tenantId) => {
    const rows = await db
      .select()
      .from(__PLURAL_CAMEL__)
      .where(eq(__PLURAL_CAMEL__.tenantId, tenantId))
      .orderBy(asc(__PLURAL_CAMEL__.createdAt), asc(__PLURAL_CAMEL__.id));
    return rows.map((row) => __SINGULAR_CAMEL__Schema.parse({ ...row, createdAt: row.createdAt.toISOString() }));
  },
  create: async (__SINGULAR_CAMEL__) => {
    await db.insert(__PLURAL_CAMEL__).values({ ...__SINGULAR_CAMEL__, createdAt: new Date(__SINGULAR_CAMEL__.createdAt) });
  },
});
