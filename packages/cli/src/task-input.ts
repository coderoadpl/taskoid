import { z } from 'zod';
import { taskUpdateInputSchema } from '@taskoid/contract';

const nullable = (value: unknown) => value === 'null' ? null : value;
const number = (value: unknown) => value === undefined ? undefined : value === 'null' ? null : Number(value);
const date = (value: unknown) => value === undefined ? undefined : value === 'null' ? null : typeof value === 'string' && value.startsWith('{') ? JSON.parse(value) : { kind: 'date', date: value };
export const taskCliUpdate = (raw: Record<string, unknown>, projectId: string | undefined) => {
  const add = z.array(z.string()).optional().parse(raw['labelAdd']);
  const remove = z.array(z.string()).optional().parse(raw['labelRemove']);
  const labels = z.array(z.string()).optional().parse(raw['label']);
  if (labels !== undefined && (add !== undefined || remove !== undefined)) throw new Error('Use --label or --label-add/--label-remove, not both');
  return taskUpdateInputSchema.parse({ title: raw['title'], description: raw['description'], projectId,
    statusId: raw['status'], sectionId: nullable(raw['section']), parentId: nullable(raw['parent']), priority: number(raw['priority']),
    due: date(raw['due']), deadline: date(raw['deadline']), start: date(raw['start']), durationMinutes: number(raw['durationMinutes']), estimate: number(raw['estimate']),
    blocked: raw['blocked'] === undefined ? undefined : raw['blocked'] === 'true' ? true : raw['blocked'] === 'false' ? false : raw['blocked'],
    blockedReason: nullable(raw['blockedReason']), assigneeActorId: nullable(raw['assignee']), epicId: raw['epic'],
    externalRefs: raw['externalRefs'] === undefined ? undefined : JSON.parse(z.string().parse(raw['externalRefs'])),
    labelIds: labels ?? (add !== undefined || remove !== undefined ? { add, remove } : undefined),
    position: raw['before'] === undefined && raw['after'] === undefined ? undefined : { before: raw['before'], after: raw['after'] }, cascade: raw['cascade'],
  });
};
