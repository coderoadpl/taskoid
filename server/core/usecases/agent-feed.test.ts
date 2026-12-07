import { describe, expect, it, vi } from 'vitest';
import { encodePublicId, type Identity } from '@taskoid/domain';
import { decodeCursor } from '@taskoid/contract';
import type { AgentFeedAuditRecord, AgentFeedRepository, AgentFeedWorkLogRecord } from '../agent-feed-port.js';
import type { Ctx } from '../context.js';
import { readAgentFeed } from './agent-feed.js';

const PROJECT = '019b0000-0000-7000-8000-0000000000a1';
const OTHER = '019b0000-0000-7000-8000-0000000000a2';
const LOG = '019b0000-0000-7000-8000-0000000000b1';
const EVENT = '019b0000-0000-7000-8000-0000000000c1';
const ACTOR = '019b0000-0000-7000-8000-0000000000d1';
const TASK = '019b0000-0000-7000-8000-0000000000e1';
const NOW = '2026-12-07T12:00:00.000Z';

const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true,
  tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', memberId: null,
};
const ctx = (patch: Partial<Identity> = {}): Ctx => ({ tenantCreationMode: 'closed', identity: { ...identity, ...patch } });
const listed = (scopes: string[]) => ctx({ projectAccess: { mode: 'listed', projectIds: [PROJECT] }, scopes });

const workLog: AgentFeedWorkLogRecord = {
  kind: 'worklog', id: LOG, occurredAt: '2026-12-07T11:30:00.000Z', agentKind: 'codex', state: 'active', host: 'mac', projectId: PROJECT,
  title: 'Session', summary: 'Secret plan', sensitive: true, taskIds: [TASK], open: { kind: 'copy', text: 'session-1', label: 'Codex session id' },
};
const audit: AgentFeedAuditRecord = {
  kind: 'audit', id: EVENT, seq: '7', occurredAt: '2026-12-07T11:00:00.000Z', action: 'task.update', entityType: 'task',
  entityId: encodePublicId('tsk', TASK) ?? '', projectId: PROJECT, actorId: ACTOR, agentKind: 'claude-code', host: 'mac', source: 'hook',
  changes: [{ field: 'title', before: 'Old', after: 'New' }],
};

const fixture = (items: (AgentFeedWorkLogRecord | AgentFeedAuditRecord)[] = [workLog, audit], next: { createdAt: string; id: string } | null = null) => {
  const read = vi.fn<AgentFeedRepository['read']>().mockResolvedValue({ items, next });
  return { agentFeed: { read }, clock: { nowIso: () => NOW } };
};

describe('readAgentFeed', () => {
  it('authorizes before touching the repository', async () => {
    const deps = fixture();
    expect(await readAgentFeed(ctx({ staffRole: null }), {}, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await readAgentFeed(ctx({ scopes: ['worklogs:read', 'audit:read'] }), {}, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await readAgentFeed(ctx({ scopes: ['projects:read'] }), {}, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await readAgentFeed(ctx({ scopes: ['projects:read', 'audit:read'] }), { kind: 'worklog' }, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await readAgentFeed(ctx({ scopes: ['projects:read', 'worklogs:read'] }), { kind: 'audit' }, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(deps.agentFeed.read).not.toHaveBeenCalled();
  });

  it('rejects invalid queries as validation errors', async () => {
    const deps = fixture();
    for (const query of [{ limit: '0' }, { limit: '201' }, { kind: 'comment' }, { cursor: 'not-a-cursor' }, { projectId: 'prj_bad' }, { extra: '1' }]) {
      expect(await readAgentFeed(ctx(), query, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(deps.agentFeed.read).not.toHaveBeenCalled();
  });

  it('passes decoded filters and the workspace access to the repository', async () => {
    const deps = fixture();
    const query = { agentKind: 'codex', host: 'mac', projectId: encodePublicId('prj', PROJECT), unrouted: 'false', limit: '10' };
    expect((await readAgentFeed(ctx(), query, deps)).ok).toBe(true);
    expect(deps.agentFeed.read).toHaveBeenCalledWith('workspace', {
      projectIds: null, includeSensitive: true, workLogItems: true, auditItems: true, withWorkLogs: true, withTasks: true, withComments: true,
    }, { agentKind: 'codex', host: 'mac', projectId: PROJECT, unrouted: false }, { after: null, limit: 10 });
  });

  it('limits an action filter or kind=audit to audit items and kind=worklog to work logs', async () => {
    const deps = fixture();
    await readAgentFeed(ctx(), { action: 'task.update' }, deps);
    await readAgentFeed(ctx(), { kind: 'audit' }, deps);
    await readAgentFeed(ctx(), { kind: 'worklog' }, deps);
    expect(deps.agentFeed.read.mock.calls.map(([, access]) => [access.workLogItems, access.auditItems])).toEqual([[false, true], [false, true], [true, false]]);
    expect(deps.agentFeed.read.mock.calls[0]?.[2]).toEqual({ action: 'task.update' });
  });

  it('returns an empty page without a read when the filters leave nothing readable', async () => {
    const deps = fixture();
    const empty = { ok: true, value: { items: [], nextCursor: null } };
    expect(await readAgentFeed(listed(['projects:read', 'worklogs:read']), { unrouted: 'true' }, deps)).toEqual(empty);
    expect(await readAgentFeed(listed(['projects:read', 'worklogs:read']), { projectId: encodePublicId('prj', OTHER) }, deps)).toEqual(empty);
    expect(await readAgentFeed(ctx({ scopes: ['projects:read', 'worklogs:read'] }), { action: 'task.update' }, deps)).toEqual(empty);
    expect(deps.agentFeed.read).not.toHaveBeenCalled();
  });

  it('scopes a listed token without sensitive, task or comment reads', async () => {
    const deps = fixture();
    await readAgentFeed(listed(['projects:read', 'worklogs:read', 'audit:read']), {}, deps);
    expect(deps.agentFeed.read.mock.calls[0]?.[1]).toEqual({
      projectIds: [PROJECT], includeSensitive: false, workLogItems: true, auditItems: true, withWorkLogs: true, withTasks: false, withComments: false,
    });
  });

  it('presents public ids, display state and redacts sensitive summaries without sensitive:read', async () => {
    const deps = fixture([workLog, { ...workLog, id: OTHER, occurredAt: '2026-12-06T11:00:00.000Z', sensitive: false, summary: 'Plain' }, audit]);
    const result = await readAgentFeed(ctx({ scopes: ['projects:read', 'worklogs:read', 'audit:read'] }), {}, deps);
    expect(result).toMatchObject({ ok: true, value: { nextCursor: null, items: [
      { kind: 'worklog', id: encodePublicId('wl', LOG), projectId: encodePublicId('prj', PROJECT), taskIds: [encodePublicId('tsk', TASK)],
        summary: '[sensitive]', displayState: 'active' },
      { kind: 'worklog', summary: 'Plain', displayState: 'stalled' },
      { kind: 'audit', id: encodePublicId('aud', EVENT), actorId: encodePublicId('act', ACTOR), projectId: encodePublicId('prj', PROJECT), seq: '7' },
    ] } });
    const owner = await readAgentFeed(ctx(), {}, fixture());
    expect(owner.ok && owner.value.items[0]).toMatchObject({ summary: 'Secret plan' });
    expect(owner.ok && 'sensitive' in (owner.value.items[0] ?? {})).toBe(false);
  });

  it('encodes the next cursor from the repository page key', async () => {
    const next = { createdAt: '2026-12-07T11:00:00.000Z', id: EVENT };
    const result = await readAgentFeed(ctx(), {}, fixture([audit], next));
    expect(result.ok && result.value.nextCursor !== null && decodeCursor(result.value.nextCursor)).toEqual(next);
  });
});
