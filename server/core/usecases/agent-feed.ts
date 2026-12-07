import {
  decodePublicId, deriveWorkLogState, encodePublicId, err, forbidden, ok, validation, validationDetails,
  type AppError, type PublicIdPrefix, type Result,
} from '@taskoid/domain';
import {
  agentFeedQuerySchema, decodeAgentFeedCursor, encodeAgentFeedCursor, PAGE_LIMIT_DEFAULT,
  type AgentFeedCursor, type AgentFeedItem, type AgentFeedPage,
} from '@taskoid/contract';
import { z } from 'zod';
import type {
  AgentFeedAuditRecord, AgentFeedBound, AgentFeedFilter, AgentFeedRepository, AgentFeedScan, AgentFeedWorkLogRecord,
} from '../agent-feed-port.js';
import { authorize, authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock } from '../ports.js';
import { workLogVisibility } from '../work-log-visibility.js';

type FeedRecord = AgentFeedWorkLogRecord | AgentFeedAuditRecord;

const SCAN_BATCH_MIN = 100;
const LOWEST_ID = '00000000-0000-0000-0000-000000000000';
const HIGHEST_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const publicId = (prefix: PublicIdPrefix, uuid: string) => z.string().parse(encodePublicId(prefix, uuid));
const publicProject = (projectId: string | null) => (projectId === null ? null : publicId('prj', projectId));
const milliseconds = (at: string) => `${at.slice(0, 23)}Z`;

const present = (record: FeedRecord, nowMs: number): AgentFeedItem => {
  const { at, ...rest } = record;
  const occurredAt = milliseconds(at);
  if (rest.kind === 'audit') {
    return { ...rest, occurredAt, id: publicId('aud', rest.id), actorId: publicId('act', rest.actorId), projectId: publicProject(rest.projectId) };
  }
  return {
    ...rest, occurredAt, id: publicId('wl', rest.id), projectId: publicProject(rest.projectId), taskIds: rest.taskIds.map((id) => publicId('tsk', id)),
    displayState: deriveWorkLogState({ state: rest.state, lastActivityAt: occurredAt }, nowMs),
  };
};

const compareDescending = (left: FeedRecord, right: FeedRecord) => {
  const keys: [string, string][] = [[left.at, right.at], [left.kind, right.kind], [left.id, right.id]];
  const differing = keys.find(([a, b]) => a !== b);
  return differing === undefined ? 0 : differing[0] < differing[1] ? 1 : -1;
};

const startBound = (cursor: AgentFeedCursor | null, kind: FeedRecord['kind']): AgentFeedBound | null => {
  if (cursor === null) return null;
  if (cursor.kind === kind) return { at: cursor.at, id: cursor.id, inclusive: false };
  return kind === 'audit' ? { at: cursor.at, id: HIGHEST_ID, inclusive: true } : { at: cursor.at, id: LOWEST_ID, inclusive: false };
};

const collect = async <T extends FeedRecord>(
  scan: (after: AgentFeedBound | null, batch: number) => Promise<AgentFeedScan<T>>, after: AgentFeedBound | null, limit: number, found: T[] = [],
): Promise<T[]> => {
  const { items, last } = await scan(after, Math.max(limit + 1, SCAN_BATCH_MIN));
  const all = [...found, ...items];
  return all.length > limit || last === null ? all : collect(scan, { ...last, inclusive: false }, limit, all);
};

export const readAgentFeed = async (
  ctx: Ctx, query: unknown, deps: { agentFeed: AgentFeedRepository; clock: Clock },
): Promise<Result<AgentFeedPage, AppError>> => {
  const tenant = authorizeTenant(ctx, 'project:read');
  if (!tenant.ok) return tenant;
  const { scopes } = ctx.identity;
  const allows = (scope: string) => scopes?.includes(scope) !== false;
  if (!allows('projects:read')) return err(forbidden('The token cannot read projects'));
  const withWorkLogs = allows('worklogs:read') && authorize(ctx, 'worklog:read') === null;
  const withAudit = allows('audit:read') && authorize(ctx, 'audit:read') === null;
  if (!withWorkLogs && !withAudit) return err(forbidden('The token cannot read work logs or audit events'));
  const parsed = agentFeedQuerySchema.safeParse(query);
  if (!parsed.success) return err(validation('Invalid agent feed query', validationDetails(parsed.error)));
  const { kind, action, agentKind, host, unrouted, cursor, limit = PAGE_LIMIT_DEFAULT } = parsed.data;
  if (kind === 'worklog' && !withWorkLogs) return err(forbidden('The token cannot read work logs'));
  if (kind === 'audit' && !withAudit) return err(forbidden('The token cannot read audit events'));
  const after = cursor === undefined ? null : decodeAgentFeedCursor(cursor);
  if (after === null && cursor !== undefined) return err(validation('Invalid cursor'));
  const projectId = parsed.data.projectId === undefined ? undefined : decodePublicId('prj', parsed.data.projectId);
  if (projectId === null) return err(validation('Invalid project id'));
  const visibility = workLogVisibility(ctx.identity);
  const empty = ok({ items: [], nextCursor: null });
  if (projectId !== undefined && visibility.projectIds !== null && !visibility.projectIds.includes(projectId)) return empty;
  if (unrouted === 'true' && !visibility.withUnrouted) return empty;
  const workLogItems = withWorkLogs && kind !== 'audit' && action === undefined;
  const auditItems = withAudit && kind !== 'worklog';
  if (!workLogItems && !auditItems) return empty;
  const withTasks = allows('tasks:read') && authorize(ctx, 'task:read') === null;
  const access = { ...visibility, withWorkLogs, withTasks, withComments: withTasks && allows('comments:read') && authorize(ctx, 'comment:read') === null };
  const filter: AgentFeedFilter = {
    ...(agentKind ? { agentKind } : {}), ...(host ? { host } : {}), ...(projectId ? { projectId } : {}),
    ...(action ? { action } : {}), ...(unrouted ? { unrouted: unrouted === 'true' } : {}),
  };
  const [logs, events] = await Promise.all([
    workLogItems ? collect((bound, batch) => deps.agentFeed.scanWorkLogs(tenant.value, access, filter, bound, batch), startBound(after, 'worklog'), limit) : [],
    auditItems ? collect((bound, batch) => deps.agentFeed.scanAudit(tenant.value, access, filter, bound, batch), startBound(after, 'audit'), limit) : [],
  ]);
  const merged = [...logs, ...events].sort(compareDescending);
  const page = merged.slice(0, limit);
  const last = page.at(-1);
  const nowMs = Date.parse(deps.clock.nowIso());
  return ok({
    items: page.map((record) => present(record, nowMs)),
    nextCursor: merged.length > limit && last ? encodeAgentFeedCursor({ at: last.at, kind: last.kind, id: last.id }) : null,
  });
};
