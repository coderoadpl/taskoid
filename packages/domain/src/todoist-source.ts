import { z } from 'zod';
import { catalogTextSchema } from './catalog-validation.js';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u);
const name = catalogTextSchema.trim().min(1);
const order = z.number().int();
const instant = z.iso.datetime({ offset: true }).max(64);
const dayOrDateTime = z.union([z.iso.date(), z.iso.datetime({ offset: true, local: true }).max(64)]);
const due = z.object({
  date: dayOrDateTime,
  datetime: dayOrDateTime.nullish(),
  timezone: z.string().min(1).nullish(),
  string: catalogTextSchema.optional(),
  lang: z.string().optional(),
  is_recurring: z.boolean().default(false),
});
const deadline = z.object({ date: z.iso.date().refine((value) => !value.startsWith('0000')), lang: z.string().optional() });

export const todoistProjectSchema = z.object({
  id, name, parent_id: id.nullish(), child_order: order.optional(), order: order.optional(),
  description: catalogTextSchema.default(''), color: z.string().optional(), is_shared: z.boolean().default(false),
  is_collapsed: z.boolean().optional(), collapsed: z.boolean().optional(), is_archived: z.boolean().optional(), is_inbox_project: z.boolean().optional(),
});
export const todoistSectionSchema = z.object({
  id, project_id: id, name, section_order: order.optional(), order: order.optional(),
  is_collapsed: z.boolean().optional(), collapsed: z.boolean().optional(),
});
export const todoistTaskSchema = z.object({
  id, project_id: id, section_id: id.nullish(), parent_id: id.nullish(), content: name,
  description: catalogTextSchema.default(''), priority: z.number().int(), labels: z.array(name).default([]),
  due: due.nullish(), deadline: deadline.nullish(), note_count: order.nonnegative().optional(),
  order: order.optional(), child_order: order.optional(), is_collapsed: z.boolean().optional(), collapsed: z.boolean().optional(),
  added_at: instant.nullish(), completed_at: instant.nullish(), checked: z.boolean().optional(), is_completed: z.boolean().optional(),
});
export const todoistLabelSchema = z.object({ id, name, order: order.optional(), color: z.string().optional() });
export const todoistCommentSchema = z.object({
  id, task_id: id, content: catalogTextSchema, posted_at: instant, posted_uid: id.nullish(),
  attachment: z.record(z.string(), z.unknown()).nullish(),
});

export const todoistFilterSchema = z.object({ id, name, query: z.string().max(4000), is_deleted: z.boolean().optional() });

export const todoistSnapshotSchema = z.strictObject({
  projects: z.array(todoistProjectSchema), sections: z.array(todoistSectionSchema), tasks: z.array(todoistTaskSchema),
  labels: z.array(todoistLabelSchema), comments: z.array(todoistCommentSchema), filters: z.array(todoistFilterSchema).default([]),
}).superRefine((snapshot, ctx) => {
  for (const [collection, rows] of Object.entries(snapshot)) {
    const ids = new Set<string>();
    for (const [index, row] of rows.entries()) {
      if (ids.has(row.id)) ctx.addIssue({ code: 'custom', path: [collection, index, 'id'], message: 'Duplicate Todoist ID' });
      ids.add(row.id);
    }
  }
});

export type TodoistSnapshot = z.output<typeof todoistSnapshotSchema>;

export const todoistSourceKey = (kind: string, id: string) => `todoist:v1:${kind}:${id}`;
export const todoistNameKey = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
export const compareTodoistIds = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
