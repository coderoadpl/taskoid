import { encodePublicId } from '@taskoid/domain';
import { describe, expect, it } from 'vitest';
import { API_ROUTES } from './routes.js';
import { WORKLOG_SCOPE_BY_ROUTE } from './scopes.js';
import {
  workLogEventInputSchema, workLogIdSchema, workLogLinkTaskInputSchema, workLogsQuerySchema, workLogToWire, workLogUpdateInputSchema, workLogUpsertInputSchema,
} from './work-log.js';

const uuid = '019b0000-0000-7000-8000-000000000001';

describe('work log contract', () => {
  it('maps every work log route to a worklogs scope', () => {
    const routes = Object.keys(API_ROUTES).filter((key) => key.startsWith('workLog'));
    expect(Object.keys(WORKLOG_SCOPE_BY_ROUTE).sort()).toEqual(routes.sort());
    expect(WORKLOG_SCOPE_BY_ROUTE.workLogs).toBe('worklogs:read');
    expect(WORKLOG_SCOPE_BY_ROUTE.workLogRoute).toBe('worklogs:write');
  });

  it('requires a host on upsert and rejects unknown fields and routing through PATCH', () => {
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', state: 'active', localSequence: 3 }).success).toBe(true);
    expect(workLogUpsertInputSchema.safeParse({ state: 'active' }).success).toBe(false);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', tenantId: 'x' }).success).toBe(false);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', localSequence: -1 }).success).toBe(false);
    expect(workLogUpdateInputSchema.safeParse({ projectId: encodePublicId('prj', uuid) }).success).toBe(false);
    expect(workLogUpdateInputSchema.safeParse({ title: 'Ship it', state: 'ended', endedAt: '2026-12-07T10:00:00+01:00' }).success).toBe(true);
  });

  it('rejects control characters in identity text and resume given as a shell string', () => {
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp\nother' }).success).toBe(false);
    expect(workLogUpsertInputSchema.safeParse({ host: 'mbp', resume: 'claude --resume x' }).success).toBe(false);
  });

  it('defaults a task link to the primary relation and caps event data', () => {
    expect(workLogLinkTaskInputSchema.parse({})).toEqual({ relation: 'primary' });
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'turn.end', data: { tokens: 12 } }).success).toBe(true);
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'turn.end', data: { blob: 'x'.repeat(16_384) } }).success).toBe(false);
    expect(workLogEventInputSchema.safeParse({ sourceEventId: 'e-1', eventName: 'Turn End' }).success).toBe(false);
  });

  it('accepts only public ids and string booleans in the list query', () => {
    expect(workLogsQuerySchema.safeParse({ unrouted: 'true', state: 'active', agentKind: 'codex' }).success).toBe(true);
    expect(workLogsQuerySchema.safeParse({ projectId: uuid }).success).toBe(false);
    expect(workLogsQuerySchema.safeParse({ unrouted: true }).success).toBe(false);
    expect(workLogIdSchema.safeParse(encodePublicId('wl', uuid)).success).toBe(true);
  });

  it('drops the tenant and token from the wire shape and encodes public ids', () => {
    const wire = workLogToWire({
      id: uuid, tenantId: 'acme', projectId: null, actorId: null, tokenId: 'tok', installationId: null, agentKind: 'codex', provider: null,
      nativeSessionId: 's-1', nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId: null, agentType: null, parentWorkLogId: null,
      t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'mbp', cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null,
      commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null, artifacts: [],
      state: 'active', evidenceLevel: 'client-reported', startedAt: '2026-12-07T10:00:00.000Z', lastActivityAt: '2026-12-07T10:00:00.000Z',
      endedAt: null, localSequence: 0, version: 1,
    });
    expect(wire.id).toBe(encodePublicId('wl', uuid));
    expect(wire).not.toHaveProperty('tenantId');
    expect(wire).not.toHaveProperty('tokenId');
  });
});
