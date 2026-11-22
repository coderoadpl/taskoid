import { asc, eq } from 'drizzle-orm';

import { taskSchema } from '@taskoid/domain';
import type { TaskRepository } from '#core/index.js';

import type { Db } from './client.js';
import { tasks } from './schema.js';

export const createTaskRepository = (db: Db): TaskRepository => ({
  listByTenant: async (tenantId) => {
    const rows = await db
      .select()
      .from(tasks)
      .where(eq(tasks.tenantId, tenantId))
      .orderBy(asc(tasks.createdAt), asc(tasks.id));
    return rows.map((row) => taskSchema.parse({ ...row, createdAt: row.createdAt.toISOString() }));
  },
  create: async (task) => {
    await db.insert(tasks).values({ ...task, createdAt: new Date(task.createdAt) });
  },
});
