import { z } from 'zod';

export const timezoneSchema = z.string().min(1).max(100).refine((timezone) => {
  if (/^[+-]/.test(timezone)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); return true; }
  catch { return false; }
}, 'Invalid IANA timezone');

export const truncateName = (value: string): string => Array.from(value).slice(0, 120).join('');
const boundedName = (schema: z.ZodString) => schema.min(1).refine((value) => Array.from(value).length <= 120, 'Name must be at most 120 characters').meta({ maxLength: 120 });

export const workspaceSettingsSchema = z.object({
  name: boundedName(z.string().trim()),
  timezone: timezoneSchema,
  weekStart: z.number().int().min(1).max(7),
  locale: z.enum(['pl', 'en']),
});
export const workspaceSchema = workspaceSettingsSchema.extend({
  name: z.string(), id: z.uuid(), tenantId: z.string(), slug: z.string(), createdAt: z.iso.datetime(),
});
export const workspaceUpdateSchema = workspaceSettingsSchema.partial().strict().refine(
  (value) => Object.values(value).some((field) => field !== undefined), 'Supply at least one setting',
).meta({ minProperties: 1 });
export type Workspace = z.infer<typeof workspaceSchema>;
export type WorkspaceUpdate = z.infer<typeof workspaceUpdateSchema>;

export const actorSchema = z.object({
  id: z.uuid(), tenantId: z.string(), kind: z.enum(['human', 'agent']),
  displayName: boundedName(z.string()), userId: z.string().nullable(),
  agentKind: z.enum(['claude-code', 't3-code', 'codex', 'other']).nullable(),
  hostLabel: z.string().nullable(), color: z.string(), disabledAt: z.iso.datetime().nullable(),
});
export type Actor = z.infer<typeof actorSchema>;

export const inboxSchema = z.object({
  id: z.uuid(), tenantId: z.string(), key: z.literal('INB'), name: z.literal('Inbox'),
});
export type Inbox = z.infer<typeof inboxSchema>;
