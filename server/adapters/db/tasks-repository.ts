import { asc, eq } from 'drizzle-orm';

import type { TaskRepository } from '#core/index.js';

import type { Db } from './client.js';
import { tasks } from './schema.js';

export const createTaskRepository = (db: Db): TaskRepository => ({
  listByTenant: async (tenantId) =>
    db
      .select()
      .from(tasks)
      .where(eq(tasks.tenantId, tenantId))
      .orderBy(asc(tasks.createdAt)),
  create: async (task) => {
    await db.insert(tasks).values(task);
  },
});
