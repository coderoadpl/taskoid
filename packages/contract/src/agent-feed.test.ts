import { encodePublicId } from '@taskoid/domain';
import { describe, expect, it } from 'vitest';
import { agentFeedItemSchema, agentFeedPageSchema, agentFeedQuerySchema, decodeAgentFeedCursor, encodeAgentFeedCursor } from './agent-feed.js';
import { encodeCursor } from './pagination.js';
import { OVERVIEW_UNROUTED_LIMIT, overviewSchema } from './overview.js';
import { API_ROUTES } from './routes.js';
import { AGENT_FEED_SCOPE_BY_ROUTE } from './scopes.js';

const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const id = (prefix: 'wl' | 'aud' | 'act' | 'prj' | 'tsk', n: number) => encodePublicId(prefix, uuid(n));
const at = '2026-12-07T10:00:00.000Z';
const open = { kind: 'copy', text: 'session-1', label: 'Codex session id' } as const;
const workLogItem = {
  kind: 'worklog', id: id('wl', 1), occurredAt: at, agentKind: 'codex', state: 'active', displayState: 'active', host: 'mac',
  projectId: null, title: 'Unrouted session', summary: null, taskIds: [id('tsk', 2)], open,
};
const auditItem = {
  kind: 'audit', id: id('aud', 3), seq: '42', occurredAt: at, action: 'task.update', entityType: 'task', entityId: id('tsk', 2),
  projectId: id('prj', 4), actorId: id('act', 5), agentKind: 'claude-code', host: 'mac', source: 'hook',
  changes: [{ field: 'title', before: 'Old', after: 'New' }],
};

describe('agent feed contract', () => {
  it('requires projects:read plus work log or audit read for the feed route', () => {
    expect(Object.keys(AGENT_FEED_SCOPE_BY_ROUTE)).toEqual(['agentFeed']);
    expect(AGENT_FEED_SCOPE_BY_ROUTE.agentFeed).toEqual({ required: 'projects:read', anyOf: ['worklogs:read', 'audit:read'] });
    expect(API_ROUTES.agentFeed).toMatchObject({ method: 'GET', path: '/api/v1/agent-feed' });
  });

  it('accepts the documented filters and rejects unknown keys and out-of-range limits', () => {
    const query = {
      agentKind: 'codex', host: 'mac', projectId: id('prj', 4), action: 'task.update', kind: 'audit', unrouted: 'false', limit: '200',
    };
    expect(agentFeedQuerySchema.safeParse(query).success).toBe(true);
    expect(agentFeedQuerySchema.safeParse({ state: 'active' }).success).toBe(false);
    expect(agentFeedQuerySchema.safeParse({ kind: 'comment' }).success).toBe(false);
    expect(agentFeedQuerySchema.safeParse({ unrouted: 'yes' }).success).toBe(false);
    expect(agentFeedQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
    expect(agentFeedQuerySchema.safeParse({ host: '' }).success).toBe(false);
  });

  it('discriminates work log and audit items on kind', () => {
    const page = agentFeedPageSchema.parse({ items: [workLogItem, auditItem], nextCursor: null });
    expect(page.items.map((item) => item.kind)).toEqual(['worklog', 'audit']);
    expect(agentFeedItemSchema.safeParse({ ...auditItem, kind: 'worklog' }).success).toBe(false);
    expect(agentFeedItemSchema.safeParse({ ...auditItem, actorId: id('prj', 5) }).success).toBe(false);
    expect(agentFeedItemSchema.safeParse({ ...workLogItem, id: id('aud', 1) }).success).toBe(false);
  });

  it('round-trips the feed cursor at microsecond precision and rejects other shapes', () => {
    const cursor = { at: '2026-12-07T10:00:00.123456Z', kind: 'worklog', id: uuid(7) } as const;
    expect(decodeAgentFeedCursor(encodeAgentFeedCursor(cursor))).toEqual(cursor);
    expect(decodeAgentFeedCursor(encodeAgentFeedCursor({ ...cursor, at: '2026-12-07T10:00:00.123Z' }))).toBeNull();
    expect(decodeAgentFeedCursor(encodeAgentFeedCursor({ ...cursor, at: '2026-13-45T10:00:00.123456Z' }))).toBeNull();
    expect(decodeAgentFeedCursor(encodeAgentFeedCursor({ ...cursor, at: '2024-02-29T23:59:59.999999Z' }))).toEqual({ ...cursor, at: '2024-02-29T23:59:59.999999Z' });
    for (const rolled of ['2026-02-31T00:00:00.000000Z', '2025-02-29T00:00:00.000000Z', '2026-04-31T10:00:00.123456Z', '2026-12-07T24:00:00.000000Z', '2026-12-07T10:60:00.000000Z']) {
      expect(decodeAgentFeedCursor(encodeAgentFeedCursor({ ...cursor, at: rolled }))).toBeNull();
    }
    expect(decodeAgentFeedCursor(encodeAgentFeedCursor({ ...cursor, at: '2026-12-07T10:00:00.123456+00:00' }))).toBeNull();
    expect(decodeAgentFeedCursor(encodeAgentFeedCursor({ ...cursor, at: '0000-01-01T00:00:00.000000Z' }))).toBeNull();
    expect(decodeAgentFeedCursor(encodeAgentFeedCursor({ ...cursor, at: '0001-01-01T00:00:00.000000Z' }))).toEqual({ ...cursor, at: '0001-01-01T00:00:00.000000Z' });
    expect(decodeAgentFeedCursor(encodeCursor({ createdAt: at, id: uuid(7) }))).toBeNull();
    expect(decodeAgentFeedCursor('%%%')).toBeNull();
  });

  it('caps the overview unrouted list', () => {
    const log = {
      id: id('wl', 1), agentKind: 'codex', state: 'active', displayState: 'stalled', host: 'mac', title: null, repoRoot: '/repo', cwd: '/repo',
      repositoryUrl: null, lastActivityAt: at, open,
    };
    const overview = { projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [] };
    expect(overviewSchema.safeParse({ ...overview, unroutedWorkLogs: [log] }).success).toBe(true);
    expect(overviewSchema.safeParse({ ...overview, unroutedWorkLogs: Array.from({ length: OVERVIEW_UNROUTED_LIMIT + 1 }, () => log) }).success).toBe(false);
    expect(overviewSchema.safeParse(overview).success).toBe(false);
  });
});
