import { defaultStatuses, projectSchema } from '@taskoid/domain';
import type { TaskRepository } from '../ports.js';
import { catalogFixture } from './project-catalog.js';

export const taskCatalogFixture = () => {
  const f = catalogFixture();
  const at = f.deps.clock.nowIso();
  const project = projectSchema.parse({ id: f.deps.ids.nextId(), tenantId: 'tenant', name: 'Inbox', key: 'INB', description: '', color: 'gray', icon: null,
    sensitivity: 'normal', parentId: null, estimateScheme: 'count', isInbox: true, archivedAt: null, deletedAt: null, createdAt: at, updatedAt: at, version: 1 });
  f.state.projects.push(project);
  f.state.statuses.push(...defaultStatuses(project.id, 'tenant', at, f.deps.ids.nextId));
  f.state.refNumbers[project.id] = 1;
  const tasks: TaskRepository = {
    relations: async () => [],
    find: async (tenantId, key) => {
      const task = f.state.tasks.find((t) => t.tenantId === tenantId && t.deletedAt === null && ('id' in key ? t.id === key.id : t.ref === key.ref));
      return task ? { task, labels: f.state.labels.filter((l) => l.tenantId === tenantId && l.deletedAt === null && task.labelIds.includes(l.id)) } : null;
    },
    listPageByTenant: async (tenantId, page) => ({ items: f.state.tasks.filter((t) => t.tenantId === tenantId && t.deletedAt === null
      && (page.allowedProjectIds === undefined || page.allowedProjectIds.includes(t.projectId))
      && (!page.projectId || t.projectId === page.projectId) && (!page.statusId || t.statusId === page.statusId) && (!page.labelId || t.labelIds.includes(page.labelId))), next: null }),
  };
  return { ...f, deps: { ...f.deps, tasks }, project };
};
