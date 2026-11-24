import { describe, expect, it } from 'vitest';
import { probeWorkspaceSettings } from './smoke-cli.js';

const workspace = {
  id: 'wsp_00000000000000000000000001', name: 'Smoke', slug: 'smoke', timezone: 'UTC',
  weekStart: 1, locale: 'en' as const, createdAt: '2026-11-24T00:00:00.000Z',
};
const me = {
  user: { id: 'user' }, email: 'smoke@example.test', name: 'Smoke', emailVerified: true,
  actor: { id: 'act_00000000000000000000000001', kind: 'human' as const, displayName: 'Smoke' },
  workspace, inboxProjectId: 'prj_00000000000000000000000001', scopes: [],
};

const fixture = (initial: 'en' | 'pl', failAudit = false, duplicate = false) => {
  let locale: string = initial;
  let event = {};
  const writes: { locale: string; key: string | undefined }[] = [];
  const command = async (args: string[]) => {
    if (args.includes('update')) {
      const next = args.at(-1);
      if (!next) throw new Error('Missing locale');
      const key = args[1];
      writes.push({ locale: next, key });
      event = {
        id: 'aud_00000000000000000000000001', tenantId: 'tenant', seq: '1', at: workspace.createdAt,
        actorUserId: 'user', actorId: me.actor.id, tokenId: null, sessionId: 'session', host: null, source: 'cli',
        requestId: 'request', idempotencyKey: key, planId: null, entityType: 'workspace', entityId: workspace.id,
        action: 'workspace.update', changes: [{ field: 'locale', before: locale, after: next }],
      };
      locale = next;
    }
    if (args.includes('audit')) {
      if (failAudit) throw new Error('Audit unavailable');
      return { items: [event, { ...event, id: 'aud_00000000000000000000000002', idempotencyKey: duplicate ? writes[0]?.key : 'independent-key' }], nextCursor: null };
    }
    return { ...workspace, locale };
  };
  return { command, writes, locale: () => locale };
};

describe('workspace smoke probe', () => {
  it.each(['pl', 'en'] as const)('changes and restores %s on every run, ignoring unrelated audit events', async (locale) => {
    const state = fixture(locale);
    await probeWorkspaceSettings(me, state.command, 'first');
    await probeWorkspaceSettings(me, state.command, 'second');
    expect(state.locale()).toBe(locale);
    expect(state.writes.map((write) => write.locale)).toEqual([locale === 'pl' ? 'en' : 'pl', locale, locale === 'pl' ? 'en' : 'pl', locale]);
    expect(state.writes[0]?.key).toBe('first');
    expect(state.writes[2]?.key).toBe('second');
    expect(new Set(state.writes.map((write) => write.key)).size).toBe(4);
  });
  it('restores the original locale even when audit verification fails', async () => {
    const state = fixture('pl', true);
    await expect(probeWorkspaceSettings(me, state.command, 'failed')).rejects.toThrow('Audit unavailable');
    expect(state.locale()).toBe('pl');
  });
  it('rejects duplicate events for its own write and still restores locale', async () => {
    const state = fixture('en', false, true);
    await expect(probeWorkspaceSettings(me, state.command, 'duplicate')).rejects.toThrow('exactly one');
    expect(state.locale()).toBe('en');
  });
});
