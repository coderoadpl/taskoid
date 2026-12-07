import {
  decodePublicId, deriveWorkLogState, encodePublicId, err, forbidden, ok, validation, validationDetails,
  type AppError, type PublicIdPrefix, type Result,
} from '@taskoid/domain';
import { agentFeedQuerySchema, encodeCursor, pageQuerySchema, type AgentFeedItem, type AgentFeedPage } from '@taskoid/contract';
import { z } from 'zod';
import type { AgentFeedAuditRecord, AgentFeedFilter, AgentFeedRepository, AgentFeedWorkLogRecord } from '../agent-feed-port.js';
import { authorize, authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock } from '../ports.js';

const REDACTED = '[sensitive]';
const publicId = (prefix: PublicIdPrefix, uuid: string) => z.string().parse(encodePublicId(prefix, uuid));
const publicProject = (projectId: string | null) => (projectId === null ? null : publicId('prj', projectId));

const present = (record: AgentFeedWorkLogRecord | AgentFeedAuditRecord, nowMs: number, readSensitive: boolean): AgentFeedItem => {
  if (record.kind === 'audit') {
    return { ...record, id: publicId('aud', record.id), actorId: publicId('act', record.actorId), projectId: publicProject(record.projectId) };
  }
  const { sensitive, ...log } = record;
  return {
    ...log, id: publicId('wl', log.id), projectId: publicProject(log.projectId), taskIds: log.taskIds.map((id) => publicId('tsk', id)),
    displayState: deriveWorkLogState({ state: log.state, lastActivityAt: log.occurredAt }, nowMs), summary: sensitive && !readSensitive && log.summary !== null ? REDACTED : log.summary,
  };
};

export const readAgentFeed = async (
  ctx: Ctx, query: unknown, deps: { agentFeed: AgentFeedRepository; clock: Clock },
): Promise<Result<AgentFeedPage, AppError>> => {
  const tenant = authorizeTenant(ctx, 'project:read');
  if (!tenant.ok) return tenant;
  const { projectAccess, scopes } = ctx.identity;
  const allows = (scope: string) => scopes?.includes(scope) !== false;
  if (!allows('projects:read')) return err(forbidden('The token cannot read projects'));
  const withWorkLogs = allows('worklogs:read') && authorize(ctx, 'worklog:read') === null;
  const withAudit = allows('audit:read') && authorize(ctx, 'audit:read') === null;
  if (!withWorkLogs && !withAudit) return err(forbidden('The token cannot read work logs or audit events'));
  const parsed = agentFeedQuerySchema.safeParse(query);
  if (!parsed.success) return err(validation('Invalid agent feed query', validationDetails(parsed.error)));
  const { kind, action, agentKind, host, unrouted, cursor, limit } = parsed.data;
  if (kind === 'worklog' && !withWorkLogs) return err(forbidden('The token cannot read work logs'));
  if (kind === 'audit' && !withAudit) return err(forbidden('The token cannot read audit events'));
  const page = pageQuerySchema.safeParse({ cursor, limit });
  if (!page.success) return err(validation('Invalid agent feed page', validationDetails(page.error)));
  const projectId = parsed.data.projectId === undefined ? undefined : decodePublicId('prj', parsed.data.projectId);
  if (projectId === null) return err(validation('Invalid project id'));
  const listed = projectAccess?.mode === 'listed' ? projectAccess.projectIds : null;
  const empty = ok({ items: [], nextCursor: null });
  if (projectId !== undefined && listed !== null && !listed.includes(projectId)) return empty;
  if (unrouted === 'true' && listed !== null) return empty;
  const workLogItems = withWorkLogs && kind !== 'audit' && action === undefined;
  const auditItems = withAudit && kind !== 'worklog';
  if (!workLogItems && !auditItems) return empty;
  const withTasks = allows('tasks:read') && authorize(ctx, 'task:read') === null;
  const filter: AgentFeedFilter = {
    ...(agentKind ? { agentKind } : {}), ...(host ? { host } : {}), ...(projectId ? { projectId } : {}),
    ...(action ? { action } : {}), ...(unrouted ? { unrouted: unrouted === 'true' } : {}),
  };
  const result = await deps.agentFeed.read(tenant.value, {
    projectIds: listed, includeSensitive: allows('sensitive:read'), workLogItems, auditItems, withWorkLogs, withTasks,
    withComments: withTasks && allows('comments:read') && authorize(ctx, 'comment:read') === null,
  }, filter, page.data);
  const nowMs = Date.parse(deps.clock.nowIso());
  return ok({
    items: result.items.map((record) => present(record, nowMs, allows('sensitive:read'))),
    nextCursor: result.next === null ? null : encodeCursor(result.next),
  });
};
