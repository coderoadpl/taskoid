import { encodePublicId, type WorkLog } from '@taskoid/domain';
import { describe, expect, it } from 'vitest';
import { API_ROUTES } from './routes.js';
import { T3_SCOPE_BY_ROUTE, WORKLOG_SCOPE_BY_ROUTE } from './scopes.js';
import { t3HostMappingPutInputSchema } from './t3.js';
import {
  workLogEventInputSchema, workLogIdSchema, workLogLinkTaskInputSchema, workLogLinkThreadInputSchema, workLogsQuerySchema, workLogToWire, workLogUpdateInputSchema, workLogUpsertInputSchema,
} from './work-log.js';

const uuid = '019b0000-0000-7000-8000-000000000001';

describe('work log contract', () => {
  it('maps every work log route to a worklogs scope', () => {
    const routes = Object.keys(API_ROUTES).filter((key) => key.startsWith('workLog'));
    expect(Object.keys(WORKLOG_SCOPE_BY_ROUTE).sort()).toEqual(routes.sort());
    expect(WORKLOG_SCOPE_BY_ROUTE.workLogs).toBe('worklogs:read');
    expect(WORKLOG_SCOPE_BY_ROUTE.workLogRoute).toBe('worklogs:write');
  });

  it('maps every T3 host mapping route to a worklogs scope', () => {
    const routes = Object.keys(API_ROUTES).filter((key) => key.startsWith('t3HostMapping'));
    expect(Object.keys(T3_SCOPE_BY_ROUTE).sort()).toEqual(routes.sort());
    expect(T3_SCOPE_BY_ROUTE.t3HostMappings).toBe('worklogs:read');
    expect(T3_SCOPE_BY_ROUTE.t3HostMappingPut).toBe('worklogs:write');
  });

  it('accepts only canonical T3 thread links for link-thread and environment ids without whitespace', () => {
    expect(workLogLinkThreadInputSchema.safeParse({ url: 'https://app.t3.codes/threads/env-1/thread-1' }).success).toBe(true);
    const internal = workLogLinkThreadInputSchema.safeParse({ url: 't3-thread://env-1/thread-1' });
    expect(internal.success).toBe(false);
    expect(internal.error?.issues.map((issue) => issue.message)).toHaveLength(1);
    expect(workLogLinkThreadInputSchema.safeParse({ url: 'https://example.com/threads/env-1/thread-1' }).success).toBe(false);
    expect(workLogLinkThreadInputSchema.safeParse({ url: 'https://app.t3.codes/threads/env-1/thread-1', extra: true }).success).toBe(false);
    expect(t3HostMappingPutInputSchema.safeParse({ environmentId: 'env-1' }).success).toBe(true);
    expect(t3HostMappingPutInputSchema.safeParse({ environmentId: 'env 1' }).success).toBe(false);
    expect(t3HostMappingPutInputSchema.safeParse({ environmentId: 'env\u0007' }).success).toBe(false);
  });

  it('requires a host on upsert and rejects unknown fields and routing through PATCH', () => {
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', state: 'active', localSequence: 3 }).success).toBe(true);
    expect(workLogUpsertInputSchema.safeParse({ state: 'active' }).success).toBe(false);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', tenantId: 'x' }).success).toBe(false);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', localSequence: -1 }).success).toBe(false);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', localSequence: 0 }).success).toBe(false);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', localSequence: 1 }).success).toBe(true);
    expect(workLogUpdateInputSchema.safeParse({ projectId: encodePublicId('prj', uuid) }).success).toBe(false);
    expect(workLogUpdateInputSchema.safeParse({ title: 'Ship it', state: 'ended', endedAt: '2026-12-07T10:00:00+01:00' }).success).toBe(true);
  });

  it('rejects control characters in identity text and resume given as a shell string', () => {
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp\nother' }).success).toBe(false);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', resume: 'claude --resume x' }).success).toBe(false);
  });

  it('accepts only web thread URLs and git repository addresses', () => {
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', threadUrl: 'https://app.t3.codes/threads/e/t', repositoryUrl: 'git@github.com:o/r.git' }).success).toBe(true);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', threadUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', repositoryUrl: 'file:///etc/passwd' }).success).toBe(false);
    expect(workLogUpdateInputSchema.safeParse({ threadUrl: 't3-thread://e/t' }).success).toBe(false);
  });

  it('defaults a task link to the primary relation and caps event data', () => {
    expect(workLogLinkTaskInputSchema.parse({})).toEqual({ relation: 'primary' });
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'turn.end', data: { tokens: 12 } }).success).toBe(true);
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'turn.end', data: { blob: 'x'.repeat(16_384) } }).success).toBe(false);
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'Turn End' }).success).toBe(false);
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'turn.end', localSequence: 4 }).success).toBe(true);
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'turn.end', localSequence: -1 }).success).toBe(false);
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'turn.end', localSequence: 0 }).success).toBe(false);
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'turn.end', localSequence: 1 }).success).toBe(true);
  });

  it('accepts only public ids and string booleans in the list query', () => {
    expect(workLogsQuerySchema.safeParse({ unrouted: 'true', state: 'active', agentKind: 'codex' }).success).toBe(true);
    expect(workLogsQuerySchema.safeParse({ state: 'stalled' }).success).toBe(true);
    expect(workLogsQuerySchema.safeParse({ state: 'zombie' }).success).toBe(false);
    expect(workLogsQuerySchema.safeParse({ projectId: uuid }).success).toBe(false);
    expect(workLogsQuerySchema.safeParse({ epicId: encodePublicId('epc', uuid) }).success).toBe(true);
    expect(workLogsQuerySchema.safeParse({ epicId: 'epc_bad' }).success).toBe(false);
    expect(workLogsQuerySchema.safeParse({ unrouted: true }).success).toBe(false);
    expect(workLogIdSchema.safeParse(encodePublicId('wl', uuid)).success).toBe(true);
  });

  const log: WorkLog = {
    id: uuid, tenantId: 'acme', projectId: null, actorId: null, tokenId: 'tok', installationId: null, agentKind: 'codex', provider: null,
    nativeSessionId: 's-1', nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId: null, agentType: null, parentWorkLogId: null,
    t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'mbp', cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null,
    commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null, artifacts: [],
    state: 'active', evidenceLevel: 'client-reported', startedAt: '2026-12-07T10:00:00.000Z', lastActivityAt: '2026-12-07T10:00:00.000Z',
    endedAt: null, localSequence: 0, version: 1,
  };

  it('drops the tenant and token from the wire shape and encodes public ids', () => {
    const wire = workLogToWire(log);
    expect(wire.id).toBe(encodePublicId('wl', uuid));
    expect(wire).not.toHaveProperty('tenantId');
    expect(wire).not.toHaveProperty('tokenId');
    expect(wire.state).toBe('active');
  });

  it('derives the stalled display state only when given the current time', () => {
    const now = Date.parse('2026-12-08T10:00:00.000Z');
    expect(workLogToWire(log, now).state).toBe('stalled');
    expect(workLogToWire(log, now - 1000).state).toBe('active');
    expect(workLogToWire({ ...log, state: 'ended' }, now + 48 * 3_600_000).state).toBe('ended');
  });

  it('computes the open action with the tenant host mappings', () => {
    expect(workLogToWire(log).open).toEqual({ kind: 'terminal', agentKind: 'codex', sessionId: 's-1', host: 'mbp', cwd: null, argv: ['codex', 'resume', 's-1'] });
    const t3 = { ...log, agentKind: 't3-code' as const, t3ThreadId: 'thread-1' };
    expect(workLogToWire(t3).open).toMatchObject({ kind: 'copy', text: 'thread-1' });
    expect(workLogToWire(t3, undefined, new Map([['mbp', 'env-1']])).open).toEqual({ kind: 'url', url: 'https://app.t3.codes/threads/env-1/thread-1' });
  });
});
