import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { workLogIdSchema } from '@taskoid/contract';
import { canonicalSlugSchema, emptyHookSessionState, hookOutboxEntrySchema, hookSessionStateSchema, type HookOutboxEntry, type HookSessionState } from '@taskoid/domain';
import { z } from 'zod';

import { osCode } from './safe-file.js';

export const hookDigest = (text: string): string => createHash('sha256').update(text).digest('hex');
export const digestSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const MAX_ENTRIES = 1000;
export const MAX_RECORD_BYTES = 256 * 1024;
const MAX_BYTES = 64 * 1024 * 1024;
const TRANSITION_BYTES = 4096;

const put = { attemptedAt: z.number().int(), credential: digestSchema };
const target = { parentId: workLogIdSchema.nullable() };
const confirmed = { ...target, logId: workLogIdSchema };
const stageSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('plan'), credential: digestSchema.optional() }),
  z.strictObject({ kind: z.literal('parent'), ...put }),
  z.strictObject({ kind: z.literal('upsert'), ...put, ...target, createdParent: z.literal(true).optional() }),
  z.strictObject({ kind: z.literal('event'), ...confirmed }),
  z.strictObject({ kind: z.literal('ack'), ...confirmed }),
]);
const deliverySchema = z.strictObject({
  stage: stageSchema,
  binding: z.strictObject({ tenant: digestSchema, user: digestSchema, slug: canonicalSlugSchema }).nullable(),
  parked: z.enum(['legacy', 'invalid', 'scope', 'retained', 'uncertain', 'rejected', 'mismatch', 'exhausted']).nullable(),
  status: z.number().int().nullable(),
  failures: z.number().int().nonnegative(),
  pending: z.strictObject({ before: digestSchema, after: hookSessionStateSchema }).nullable(),
});
export type Delivery = z.infer<typeof deliverySchema>;
export const initialDelivery = (credential?: string): Delivery => ({ stage: { kind: 'plan', credential }, binding: null, parked: null, status: null, failures: 0, pending: null });
export interface QueuedEntry { id: string; entry: HookOutboxEntry; delivery: Delivery }

const payload = hookOutboxEntrySchema.strict().extend({
  origin: z.url().refine((value) => /^https?:$/u.test(new URL(value).protocol) && new URL(value).origin === value),
  workspace: canonicalSlugSchema.nullable(),
});
const diskSchema = payload.extend({ version: z.literal(3), delivery: deliverySchema });
export const diskRecord = ({ entry, delivery }: QueuedEntry) => diskSchema.parse({ ...entry, version: 3, delivery });

const decode = (path: string, id: string, legacy: boolean): QueuedEntry | null => {
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)));
  const parsed = diskSchema.safeParse(raw);
  if (parsed.success && !legacy) {
    const { delivery, ...fields } = parsed.data;
    if (hookDigest(fields.key) !== id || (delivery.stage.kind !== 'plan' && delivery.binding === null)) return null;
    if (delivery.stage.kind === 'event' && fields.workLogEvent === null) return null;
    if (delivery.stage.kind === 'parent' && (fields.agentId === null || fields.parent === null)) return null;
    if ('parentId' in delivery.stage && (fields.agentId === null) !== (delivery.stage.parentId === null)) return null;
    if (delivery.pending !== null && (delivery.stage.kind !== 'plan' || delivery.pending.after.lastSequence !== fields.sequence)) return null;
    if (delivery.stage.kind === 'plan' && delivery.stage.credential === undefined) delivery.parked = 'legacy';
    return { id, entry: { ...fields, version: 2 }, delivery };
  }
  // A crash during offline conversion can leave v2 bytes under the new suffix.
  const entry = payload.parse(raw);
  if (hookDigest(entry.key) !== id) return null;
  return { id, entry, delivery: { ...initialDelivery(), parked: 'legacy' } };
};

type SessionScope = Pick<HookOutboxEntry, 'origin' | 'workspace' | 'nativeSessionId'> & { harness: string };
export const sessionFile = (scope: SessionScope, installationId: string): string =>
  `${hookDigest([scope.origin, scope.workspace ?? '', installationId, scope.harness, scope.nativeSessionId].join('|'))}.json`;

export const readSession = (root: string, name: string): HookSessionState => {
  const path = join(root, 'sessions', name);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info === undefined) return emptyHookSessionState();
  if (!info.isFile()) throw new Error('Unreadable hook session');
  return hookSessionStateSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path))));
};

const sessionOf = (entry: HookOutboxEntry) => sessionFile(entry, String(entry.upsert['installationId']));
const checkSessions = (root: string, records: QueuedEntry[]) => {
  const states = new Map<string, HookSessionState>();
  const blocked = new Set<string>();
  for (const { entry, delivery: { pending } } of records) {
    const name = sessionOf(entry);
    if (blocked.has(name)) continue;
    try {
      const state = states.get(name) ?? readSession(root, name);
      states.set(name, state);
      if (pending === null) continue;
      const current = hookDigest(JSON.stringify(state));
      if (pending.before !== current && hookDigest(JSON.stringify(pending.after)) !== current) blocked.add(name);
    } catch { blocked.add(name); }
  }
  return { states, blocked };
};

// Reload after acquiring the stripe: another process may have advanced or removed this item.
export const reloadEntry = (root: string, queued: QueuedEntry): QueuedEntry | null => {
  const path = join(root, 'entries', queued.id);
  const current = lstatSync(`${path}.v3`, { throwIfNoEntry: false });
  const legacy = lstatSync(`${path}.json`, { throwIfNoEntry: false });
  const file = current ?? legacy;
  if (file === undefined || !file.isFile() || file.size > MAX_RECORD_BYTES || (current && legacy)) return null;
  const fresh = decode(`${path}.${legacy ? 'json' : 'v3'}`, queued.id, legacy !== undefined);
  return fresh !== null && fresh.entry.key === queued.entry.key && fresh.entry.sequence === queued.entry.sequence
    && sessionOf(fresh.entry) === sessionOf(queued.entry) && fresh.delivery.pending === null ? fresh : null;
};

export const scanOutbox = (root: string, sessions = false) => {
  const directory = join(root, 'entries');
  let names: string[];
  try {
    names = readdirSync(directory).filter((name) => !name.startsWith('.') && (name.endsWith('.json') || name.endsWith('.v3')));
  } catch (error) {
    if (osCode(error) !== 'ENOENT') throw error;
    names = [];
  }
  const leaves = new Set(names);
  const ids = new Set(names.map((name) => name.split('.')[0] ?? ''));
  const records: QueuedEntry[] = [];
  let bytes = 0;
  for (const name of names) {
    const path = join(directory, name);
    const id = name.split('.')[0] ?? '';
    const legacy = name.endsWith('.json');
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    bytes += stat.size + TRANSITION_BYTES;
    if (!stat.isFile() || stat.size > MAX_RECORD_BYTES || !digestSchema.safeParse(id).success || name !== `${id}.${legacy ? 'json' : 'v3'}`) continue;
    if (leaves.has(`${id}.${legacy ? 'v3' : 'json'}`)) continue;
    try {
      const record = decode(path, id, legacy);
      if (record !== null) records.push(record);
    } catch { /* Unreadable records still occupy a slot. */ }
  }
  records.sort((a, b) => a.entry.sequence - b.entry.sequence || a.id.localeCompare(b.id));
  const free = MAX_BYTES - bytes - TRANSITION_BYTES;
  const total = names.length;
  const { states, blocked } = checkSessions(root, sessions ? records : []);
  const usable = records.filter(({ entry }) => !blocked.has(sessionOf(entry)));
  const parked = usable.filter(({ delivery }) => delivery.parked !== null).length;
  const summary = { total, pending: usable.length - parked, parked, blocked: total - usable.length, limit: MAX_ENTRIES, full: total >= MAX_ENTRIES || free <= 0 };
  return { records, summary, ids, free, states, blocked };
};

const shellArg = (value: string) => /^[a-zA-Z0-9_./:-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
const scopeFix = (root: string, { id, entry, delivery }: QueuedEntry) => {
  const scope = `taskoid --origin ${shellArg(entry.origin)} --workspace ${shellArg(entry.workspace ?? delivery.binding?.slug ?? '<workspace>')}`;
  const rebind = delivery.stage.kind === 'plan' && delivery.binding === null;
  const replay = `${scope} sync --replay ${id}${rebind ? " --confirm-user '<userId>'" : ''} --outbox-dir ${shellArg(root)}`;
  return rebind
    ? `Verify the recipient with \`${scope} --json whoami\`. If correct, replace <userId> with data.userId in \`${replay}\`.`
    : `Use the original account and workspace for \`${replay}\`.`;
};

export const inspectOutbox = (root: string) => {
  const { records, summary, blocked } = scanOutbox(root, true);
  return { ...summary, items: records.map((queued) => {
    const { id, entry, delivery } = queued;
    const reason = blocked.has(sessionOf(entry)) ? 'session' : delivery.parked;
    return { id, createdAt: entry.createdAt, stage: delivery.stage.kind, reason, status: delivery.status,
      ...(reason === 'scope' ? { next: scopeFix(root, queued) } : {}) };
  }) };
};

export const outboxLine = (s: ReturnType<typeof scanOutbox>['summary']): string =>
  `outbox: ${String(s.pending)} pending, ${String(s.parked)} parked, ${String(s.blocked)} unreadable (${String(s.total)}/${String(s.limit)}${s.full ? ', full' : ''})`;
