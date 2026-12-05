import { z } from 'zod';

const canonicalZone = (timezone: string): string | null => {
  if (/^[+-]/.test(timezone)) return null;
  try { return new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone; }
  catch { return null; }
};
// PostgreSQL reads aliases such as 'PST' as fixed offsets or rejects them, so only the canonical id reaches storage.
export const timezoneSchema = z.string().min(1).max(100).refine((timezone) => canonicalZone(timezone) !== null, 'Invalid IANA timezone')
  .overwrite((timezone) => canonicalZone(timezone) ?? timezone);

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

export const ACTOR_AGENT_KINDS = ['claude-code', 'codex', 't3-code', 'antigravity', 'other'] as const;

export const actorSchema = z.object({
  id: z.uuid(), tenantId: z.string(), kind: z.enum(['human', 'agent']),
  displayName: boundedName(z.string()), userId: z.string().nullable(),
  agentKind: z.enum(ACTOR_AGENT_KINDS).nullable(),
  hostLabel: z.string().nullable(), color: z.string(), disabledAt: z.iso.datetime().nullable(),
});
export type Actor = z.infer<typeof actorSchema>;

export const inboxSchema = z.object({
  id: z.uuid(), tenantId: z.string(), key: z.literal('INB'), name: z.string(),
});
export type Inbox = z.infer<typeof inboxSchema>;
