import { describe, expect, it, vi } from 'vitest';
import { appError, decodePublicId, encodePublicId, err, formatApiToken, ok, parseApiToken, type Actor, type Identity } from '@taskoid/domain';
import type { ApiTokenCrypto, ApiTokenPrincipalRow, ApiTokenRecord, ApiTokenRepository } from '../api-token-port.js';
import type { Ctx } from '../context.js';
import {
  authenticateApiToken,
  createApiToken,
  listApiTokens,
  revokeApiToken,
  rotateApiToken,
  type ApiTokenDeps,
} from './api-tokens.js';

const TENANT = 'tenant-a';
const USER = 'user-a';
const NOW = '2026-12-19T10:00:00.000Z';
const PROJECT = '00000000-0000-4000-8000-0000000000a1';

const fnvHex = (input: string): string => {
  let out = '';
  for (let round = 0; round < 8; round += 1) {
    let hash = 0x811c9dc5 ^ round;
    for (const char of input) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
    out += hash.toString(16).padStart(8, '0');
  }
  return out;
};

const fakeCrypto = (): ApiTokenCrypto & { equals: ReturnType<typeof vi.fn> } => {
  let counter = 0;
  return {
    env: 'self',
    currentPepperVersion: 2,
    newSelector: () => (counter += 1).toString(16).padStart(24, '0'),
    newSecret: () => `S${String(counter)}`.padEnd(43, 'x'),
    digest: (version, selector, secret) => (version === 1 || version === 2 ? fnvHex(`${String(version)}|${selector}|${secret}`) : null),
    equals: vi.fn((left: string, right: string) => left === right),
  };
};

const humanActor: Actor = {
  id: '00000000-0000-4000-8000-0000000000c1', tenantId: TENANT, kind: 'human', displayName: 'Ada',
  userId: USER, agentKind: null, hostLabel: null, color: 'blue', disabledAt: null,
};

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  actor: humanActor, userId: USER, email: 'ada@example.test', name: 'Ada', emailVerified: true,
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: null, memberId: 'member-a', authenticatedAt: NOW, ...overrides,
});

const ctxOf = (overrides: Partial<Identity> = {}): Ctx => ({ identity: identity(overrides), tenantCreationMode: 'open' });

const fixture = () => {
  const tokens = new Map<string, ApiTokenRecord>();
  const actors = new Map<string, Actor>([[humanActor.id, humanActor]]);
  let nextId = 0;
  let now = NOW;
  const toRecord = (token: Parameters<ApiTokenRepository['insert']>[0], actorId: string, rotatedFromId: string | null): ApiTokenRecord => ({
    id: token.id, tenantId: token.tenantId, userId: token.userId, actorId, name: token.name, kind: token.kind, env: token.env,
    selector: token.selector, secretDigest: token.secretDigest, pepperVersion: token.pepperVersion, scopes: token.scopes,
    projectAccess: token.projectAccess, agent: token.actor.kind === 'agent' ? { kind: token.actor.agentKind, host: token.actor.host } : null,
    createdAt: token.createdAt, expiresAt: token.expiresAt, lastUsedAt: null, revokedAt: null, rotatedFromId,
  });
  const repository: ApiTokenRepository = {
    findPrincipal: (selector) => {
      const token = [...tokens.values()].find((row) => row.selector === selector);
      const actor = token === undefined ? undefined : actors.get(token.actorId);
      const row: ApiTokenPrincipalRow | null = token === undefined || actor === undefined ? null : {
        token, actor, user: { id: token.userId, email: 'ada@example.test', name: 'Ada', emailVerified: true },
      };
      return Promise.resolve(row);
    },
    listForUser: (tenantId, userId) => Promise.resolve([...tokens.values()].filter((row) => row.tenantId === tenantId && row.userId === userId)),
    findForUser: (tenantId, userId, id) => {
      const row = tokens.get(id);
      return Promise.resolve(row !== undefined && row.tenantId === tenantId && row.userId === userId ? row : null);
    },
    countExistingProjects: (_tenantId, projectIds) => Promise.resolve(projectIds.filter((id) => id === PROJECT).length),
    insert: (token) => {
      let actorId = token.actor.kind === 'existing' ? token.actor.actorId : token.actor.newActorId;
      if (token.actor.kind === 'agent') {
        actors.set(actorId, { ...humanActor, id: actorId, kind: 'agent', userId: null, agentKind: token.actor.agentKind, hostLabel: token.actor.host });
      }
      actorId = actors.get(actorId)?.id ?? actorId;
      const record = toRecord(token, actorId, null);
      tokens.set(record.id, record);
      return Promise.resolve(ok(record));
    },
    rotate: (rotation) => {
      const predecessor = tokens.get(rotation.predecessorId);
      if (predecessor === undefined || [...tokens.values()].some((row) => row.rotatedFromId === predecessor.id)) {
        return Promise.resolve(err(appError('conflict', 'Already rotated')));
      }
      tokens.set(predecessor.id, {
        ...predecessor,
        expiresAt: rotation.predecessorExpiresAt,
        revokedAt: rotation.revokePredecessor ? rotation.now : predecessor.revokedAt,
      });
      const record = toRecord(rotation.successor, predecessor.actorId, predecessor.id);
      tokens.set(record.id, record);
      return Promise.resolve(ok(record));
    },
    revoke: (tenantId, userId, id, at) => {
      const row = tokens.get(id);
      if (row === undefined || row.tenantId !== tenantId || row.userId !== userId) return Promise.resolve(null);
      const revoked = { ...row, revokedAt: row.revokedAt ?? at };
      tokens.set(id, revoked);
      return Promise.resolve(revoked);
    },
    touch: vi.fn((id: string, at: Date) => {
      const row = tokens.get(id);
      if (row !== undefined) tokens.set(id, { ...row, lastUsedAt: at });
      return Promise.resolve();
    }),
    selfIssue: () => Promise.resolve(err(appError('conflict', 'Not used'))),
  };
  const crypto = fakeCrypto();
  const deps: ApiTokenDeps = {
    apiTokens: repository,
    apiTokenSettings: { crypto, maxDays: 180 },
    clock: { nowIso: () => now },
    ids: { nextId: () => `00000000-0000-4000-8000-${(nextId += 1).toString(16).padStart(12, '0')}` },
  };
  return { deps, tokens, actors, crypto, repository, setNow: (iso: string) => { now = iso; } };
};

const mint = async (f: ReturnType<typeof fixture>, input: Partial<Parameters<typeof createApiToken>[1]> = {}) => {
  const issued = await createApiToken(ctxOf(), {
    name: 'CLI', scopes: ['tasks:read', 'tasks:create'], projectAccess: { mode: 'all_including_future' }, ...input,
  }, f.deps);
  if (!issued.ok) throw new Error(issued.error.message);
  return issued.value;
};

const secretOf = (raw: string): string => {
  const parts = parseApiToken(raw);
  if (!parts) throw new Error('The issued token does not parse');
  expect(parts.secret).toHaveLength(43);
  return parts.secret;
};

describe('API token management', () => {
  it('returns the raw token once and stores only its digest', async () => {
    const f = fixture();
    const issued = await mint(f);
    expect(issued.secret).toMatch(/^taskoid_self_v1_[0-9a-f]{24}_[A-Za-z0-9_-]{43}_[0-9a-f]{8}$/);
    const [stored] = [...f.tokens.values()];
    expect(stored?.secretDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(secretOf(issued.secret));
    expect(stored).toMatchObject({ pepperVersion: 2, env: 'self', kind: 'personal', actorId: humanActor.id });
    expect(stored?.expiresAt.toISOString()).toBe('2027-03-19T10:00:00.000Z');
    expect(JSON.stringify(issued.token)).not.toContain(stored?.secretDigest);
    expect(issued.token.displayPrefix).toBe(`taskoid_self_v1_${stored?.selector.slice(0, 6) ?? ''}…`);
  });

  it('never lists a digest or a raw token', async () => {
    const f = fixture();
    const issued = await mint(f);
    const listed = await listApiTokens(ctxOf(), f.deps);
    expect(listed).toMatchObject({ ok: true, value: { items: [{ id: issued.token.id, name: 'CLI' }] } });
    const body = JSON.stringify(listed);
    expect(body).not.toContain(issued.secret);
    expect(body).not.toContain([...f.tokens.values()][0]?.secretDigest);
    expect(body).not.toContain('secretDigest');
  });

  it('creates an agent token on its own agent actor and resolves listed projects', async () => {
    const f = fixture();
    const issued = await mint(f, {
      agent: { kind: 'claude-code', host: 'elitedesk' },
      projectAccess: { mode: 'listed', projectIds: [encodePublicId('prj', PROJECT) ?? ''] },
    });
    expect(issued.token).toMatchObject({ kind: 'agent', agent: { kind: 'claude-code', host: 'elitedesk' } });
    const [stored] = [...f.tokens.values()];
    expect(stored?.actorId).not.toBe(humanActor.id);
    expect(stored?.projectAccess).toEqual({ mode: 'listed', projectIds: [PROJECT] });
  });

  it('rejects an unknown project, an overlong lifetime and an unconfigured instance', async () => {
    const f = fixture();
    const missing = encodePublicId('prj', '00000000-0000-4000-8000-0000000000ff') ?? '';
    const input = { name: 'CLI', scopes: ['tasks:read' as const], projectAccess: { mode: 'listed' as const, projectIds: [missing] } };
    expect(await createApiToken(ctxOf(), input, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await createApiToken(ctxOf(), { ...input, projectAccess: { mode: 'all_including_future' }, expiresInDays: 181 }, f.deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await createApiToken(ctxOf(), { ...input, projectAccess: { mode: 'all_including_future' } }, { ...f.deps, apiTokenSettings: null }))
      .toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(f.tokens.size).toBe(0);
  });

  it('refuses token management to a token principal, a visitor and an agent actor', async () => {
    const f = fixture();
    const input = { name: 'CLI', scopes: ['tasks:read' as const], projectAccess: { mode: 'all_including_future' as const } };
    expect(await createApiToken(ctxOf({ scopes: ['tasks:read'] }), input, f.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await listApiTokens(ctxOf({ scopes: [] }), f.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await createApiToken(ctxOf({ memberId: null }), input, f.deps)).toMatchObject({ ok: false });
    expect(await createApiToken(ctxOf({ actor: { ...humanActor, kind: 'agent' } }), input, f.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.tokens.size).toBe(0);
  });

  it('keeps tokens private to their owner and workspace', async () => {
    const f = fixture();
    const issued = await mint(f);
    const stranger = ctxOf({ userId: 'user-b' });
    const otherTenant = ctxOf({ tenantId: 'tenant-b' });
    for (const ctx of [stranger, otherTenant]) {
      expect(await listApiTokens(ctx, f.deps)).toMatchObject({ ok: true, value: { items: [] } });
      expect(await revokeApiToken(ctx, issued.token.id, {}, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await rotateApiToken(ctx, issued.token.id, {}, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    }
    expect([...f.tokens.values()][0]?.revokedAt).toBeNull();
  });

  it('rotates with an overlap and never adds scopes', async () => {
    const f = fixture();
    const issued = await mint(f);
    expect(await rotateApiToken(ctxOf(), issued.token.id, { scopes: ['tasks:read', 'tasks:delete'] }, f.deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const rotated = await rotateApiToken(ctxOf(), issued.token.id, { scopes: ['tasks:read'], overlapSeconds: 120 }, f.deps);
    expect(rotated).toMatchObject({ ok: true, value: { token: { scopes: ['tasks:read'], rotatedFromId: issued.token.id } } });
    if (!rotated.ok) return;
    expect(rotated.value.secret).not.toBe(issued.secret);
    const predecessor = f.tokens.get(decodePublicId('tok', issued.token.id) ?? '');
    expect(predecessor?.expiresAt.toISOString()).toBe('2026-12-19T10:02:00.000Z');
    expect(predecessor?.revokedAt).toBeNull();
    expect(await rotateApiToken(ctxOf(), issued.token.id, {}, f.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('revokes a compromised token at once and refuses an overlap for it', async () => {
    const f = fixture();
    const issued = await mint(f);
    expect(await rotateApiToken(ctxOf(), issued.token.id, { compromised: true, overlapSeconds: 60 }, f.deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await rotateApiToken(ctxOf(), issued.token.id, { compromised: true }, f.deps)).toMatchObject({ ok: true });
    const predecessor = f.tokens.get(decodePublicId('tok', issued.token.id) ?? '');
    expect(predecessor?.revokedAt?.toISOString()).toBe(NOW);
    expect(await authenticateApiToken(issued.secret, { dryRun: false }, f.deps)).toBeNull();
  });

  it('refuses to rotate a revoked or expired token', async () => {
    const f = fixture();
    const revoked = await mint(f);
    await revokeApiToken(ctxOf(), revoked.token.id, {}, f.deps);
    expect(await rotateApiToken(ctxOf(), revoked.token.id, {}, f.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const expiring = await mint(f, { expiresInDays: 1 });
    f.setNow('2026-12-20T10:00:00.000Z');
    expect(await rotateApiToken(ctxOf({ authenticatedAt: '2026-12-20T09:59:00.000Z' }), expiring.token.id, {}, f.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('creates and rotates only within five minutes of the last sign-in', async () => {
    const f = fixture();
    const input = { name: 'CLI', scopes: ['tasks:read' as const], projectAccess: { mode: 'all_including_future' as const } };
    const recentAuth = { ok: false, error: { code: 'recent_auth_required', details: { maxAgeSeconds: 300 } } };
    expect(await createApiToken(ctxOf({ authenticatedAt: '2026-12-19T09:55:00.000Z' }), input, f.deps)).toMatchObject({ ok: true });
    expect(await createApiToken(ctxOf({ authenticatedAt: '2026-12-19T09:54:59.999Z' }), input, f.deps)).toMatchObject(recentAuth);
    const { authenticatedAt: signedInAt, ...withoutSignIn } = identity();
    expect(signedInAt).toBe(NOW);
    expect(await createApiToken({ identity: withoutSignIn, tenantCreationMode: 'open' }, input, f.deps)).toMatchObject(recentAuth);
    expect(await createApiToken(ctxOf({ authenticatedAt: 'not a date' }), input, f.deps)).toMatchObject(recentAuth);
    const issued = await mint(f);
    expect(await rotateApiToken(ctxOf({ authenticatedAt: '2026-12-19T09:50:00.000Z' }), issued.token.id, {}, f.deps)).toMatchObject(recentAuth);
    expect(f.tokens.size).toBe(2);
    expect(await rotateApiToken(ctxOf(), issued.token.id, {}, f.deps)).toMatchObject({ ok: true });
  });

  it('rejects a sign-in time more than a minute in the future', async () => {
    const f = fixture();
    const input = { name: 'CLI', scopes: ['tasks:read' as const], projectAccess: { mode: 'all_including_future' as const } };
    expect(await createApiToken(ctxOf({ authenticatedAt: '2026-12-19T10:01:00.000Z' }), input, f.deps)).toMatchObject({ ok: true });
    expect(await createApiToken(ctxOf({ authenticatedAt: '2026-12-19T10:01:00.001Z' }), input, f.deps))
      .toMatchObject({ ok: false, error: { code: 'recent_auth_required' } });
    const issued = await mint(f);
    expect(await rotateApiToken(ctxOf({ authenticatedAt: '2027-12-19T10:00:00.000Z' }), issued.token.id, {}, f.deps))
      .toMatchObject({ ok: false, error: { code: 'recent_auth_required' } });
  });

  it('revokes idempotently', async () => {
    const f = fixture();
    const issued = await mint(f);
    const first = await revokeApiToken(ctxOf(), issued.token.id, { reason: 'lost laptop' }, f.deps);
    f.setNow('2026-12-19T11:00:00.000Z');
    const second = await revokeApiToken(ctxOf(), issued.token.id, {}, f.deps);
    expect(first).toMatchObject({ ok: true, value: { token: { revokedAt: NOW } } });
    expect(second).toMatchObject({ ok: true, value: { token: { revokedAt: NOW } } });
    expect(await revokeApiToken(ctxOf(), 'tok_bogus', {}, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('authenticateApiToken', () => {
  it('returns the grant with scopes, access and the token actor', async () => {
    const f = fixture();
    const issued = await mint(f);
    const user = await authenticateApiToken(issued.secret, { dryRun: false }, f.deps);
    expect(user).toMatchObject({
      userId: USER,
      apiToken: { tenantId: TENANT, actor: { id: humanActor.id }, scopes: ['tasks:read', 'tasks:create'], projectAccess: { mode: 'all_including_future' } },
    });
    expect(user?.sessionId).toBeUndefined();
    expect(f.crypto.equals).toHaveBeenCalled();
  });

  it('rejects malformed, tampered, foreign-environment and unknown tokens', async () => {
    const f = fixture();
    const issued = await mint(f);
    const secret = secretOf(issued.secret);
    const tampered = issued.secret.replace(secret, `${secret.slice(0, -1)}${secret.endsWith('x') ? 'y' : 'x'}`);
    expect(await authenticateApiToken('taskoid_self_v1_garbage', { dryRun: false }, f.deps)).toBeNull();
    expect(await authenticateApiToken(tampered, { dryRun: false }, f.deps)).toBeNull();
    expect(await authenticateApiToken(issued.secret.replace('taskoid_self_', 'taskoid_live_'), { dryRun: false }, f.deps)).toBeNull();
    f.crypto.equals.mockClear();
    const unknown = formatApiToken({ env: 'self', selector: 'f'.repeat(24), secret });
    expect(await authenticateApiToken(unknown, { dryRun: false }, f.deps)).toBeNull();
    expect(f.crypto.equals).toHaveBeenCalledTimes(1);
    expect(await authenticateApiToken(issued.secret, { dryRun: false }, { ...f.deps, apiTokenSettings: null })).toBeNull();
  });

  it('rejects an expired, revoked or disabled-actor token', async () => {
    const f = fixture();
    const expiring = await mint(f, { expiresInDays: 1 });
    const revoked = await mint(f);
    await revokeApiToken(ctxOf(), revoked.token.id, {}, f.deps);
    const agent = await mint(f, { agent: { kind: 'codex', host: 'mac-mini' } });
    const agentRow = f.tokens.get(decodePublicId('tok', agent.token.id) ?? '');
    const agentActor = f.actors.get(agentRow?.actorId ?? '');
    if (agentActor === undefined) throw new Error('agent actor missing');
    expect(await authenticateApiToken(agent.secret, { dryRun: true }, f.deps)).not.toBeNull();
    f.actors.set(agentActor.id, { ...agentActor, disabledAt: NOW });
    expect(await authenticateApiToken(agent.secret, { dryRun: false }, f.deps)).toBeNull();
    expect(await authenticateApiToken(revoked.secret, { dryRun: false }, f.deps)).toBeNull();
    f.setNow('2026-12-20T10:00:00.000Z');
    expect(await authenticateApiToken(expiring.secret, { dryRun: false }, f.deps)).toBeNull();
  });

  it('touches last use at most once a minute and never on a dry run', async () => {
    const f = fixture();
    const issued = await mint(f);
    await authenticateApiToken(issued.secret, { dryRun: true }, f.deps);
    expect(f.repository.touch).not.toHaveBeenCalled();
    await authenticateApiToken(issued.secret, { dryRun: false }, f.deps);
    await authenticateApiToken(issued.secret, { dryRun: false }, f.deps);
    expect(f.repository.touch).toHaveBeenCalledTimes(1);
    f.setNow('2026-12-19T10:01:01.000Z');
    await authenticateApiToken(issued.secret, { dryRun: false }, f.deps);
    expect(f.repository.touch).toHaveBeenCalledTimes(2);
  });
});
