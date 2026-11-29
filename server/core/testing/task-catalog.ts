import { defaultStatuses, localDateOf, projectSchema, type Task } from '@taskoid/domain';
import type { TaskRepository } from '../ports.js';
import { catalogFixture } from './project-catalog.js';

const inRange = (spec: Task['due'], from: string | undefined, to: string | undefined) => {
  if (from === undefined && to === undefined) return true;
  if (spec === null) return false;
  const day = localDateOf(spec);
  return (from === undefined || day >= from) && (to === undefined || day <= to);
};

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
      && (!page.projectId || t.projectId === page.projectId) && (!page.statusId || t.statusId === page.statusId) && (!page.labelId || t.labelIds.includes(page.labelId))
      && inRange(t.due, page.dueFrom, page.dueTo) && inRange(t.deadline, page.deadlineFrom, page.deadlineTo)
      && (page.hasDue === undefined || page.hasDue === (t.due !== null)) && (page.open === undefined || page.open !== ['completed', 'cancelled'].includes(t.statusCategory))), next: null }),
    quickAddDirectory: async (tenantId) => ({
      projects: f.state.projects.filter((p) => p.tenantId === tenantId && p.deletedAt === null && p.archivedAt === null).map(({ id, name, key, isInbox }) => ({ id, name, key, isInbox })),
      sections: f.state.sections.filter((s) => s.tenantId === tenantId && s.deletedAt === null && s.archivedAt === null).map(({ id, projectId, name }) => ({ id, projectId, name })),
      labels: f.state.labels.filter((l) => l.tenantId === tenantId && l.deletedAt === null).map(({ id, name }) => ({ id, name })),
      actors: [],
    }),
  };
  return { ...f, deps: { ...f.deps, tasks }, project };
};
