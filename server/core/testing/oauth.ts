import { OAUTH_SCOPES, type Actor } from '@taskoid/domain';
import type {
  OAuthAccessPrincipal, OAuthClient, OAuthCodeRecord, OAuthCrypto, OAuthDevicePoll, OAuthDeviceRecord, OAuthGrantRecord, OAuthGrantView, OAuthRefreshRecord,
  OAuthRepository, OAuthSettings, OAuthUnusedSuccessor,
} from '../oauth-port.js';
import type { OAuthDeps } from '../usecases/oauth-server.js';

export const OAUTH_TEST_ISSUER = 'http://localhost';
export const OAUTH_TEST_TENANT = 'tenant-a';
export const OAUTH_TEST_USER = 'user-a';

const fnvHex = (input: string): string => {
  let out = '';
  for (let round = 0; round < 8; round += 1) {
    let hash = 0x811c9dc5 ^ round;
    for (const char of input) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
    out += hash.toString(16).padStart(8, '0');
  }
  return out;
};

export const fakeOAuthCrypto = (): OAuthCrypto => {
  let counter = 0;
  return {
    currentPepperVersion: 1,
    newSelector: () => (counter += 1).toString(16).padStart(24, '0'),
    newSecret: () => `S${String(counter)}`.padEnd(43, 'x'),
    newUserCode: () => `BCDF${'GHJKLMNPQRSTVWXZ'.charAt(counter % 16).repeat(4)}`,
    digest: (kind, version, selector, secret) => (version === 1 ? fnvHex(`${kind}|${selector}|${secret}`) : null),
    equals: (left, right) => left === right,
    s256: (verifier) => fnvHex(verifier).slice(0, 43),
  };
};

export const oauthTestActor: Actor = {
  id: '00000000-0000-4000-8000-0000000000c1', tenantId: OAUTH_TEST_TENANT, kind: 'human', displayName: 'Ada',
  userId: OAUTH_TEST_USER, agentKind: null, hostLabel: null, color: 'blue', disabledAt: null,
};

export const oauthTestClient: OAuthClient = {
  id: '00000000-0000-4000-8000-0000000000d1',
  clientId: 'taskoid-cli',
  name: 'Taskoid CLI',
  redirectUris: ['http://127.0.0.1/callback', 'taskoid://oauth/callback'],
  scopes: OAUTH_SCOPES,
  resources: ['api', 'mcp'],
  deviceGrant: true,
  disabledAt: null,
};

const otherClient: OAuthClient = { ...oauthTestClient, id: '00000000-0000-4000-8000-0000000000d2', clientId: 'other-app', name: 'Other', deviceGrant: false };
const disabledClient: OAuthClient = { ...oauthTestClient, id: '00000000-0000-4000-8000-0000000000d3', clientId: 'retired-app', disabledAt: new Date(0) };

export const createOAuthFixture = (start = '2026-12-19T10:00:00.000Z') => {
  const grants = new Map<string, OAuthGrantRecord>();
  const codes = new Map<string, Omit<OAuthCodeRecord, 'grant'> & { grantId: string; consumedAt: Date | null }>();
  const refreshTokens = new Map<string, Omit<OAuthRefreshRecord, 'grant' | 'unusedSuccessor'> & { grantId: string; rotatedFromId: string | null }>();
  const accessTokens = new Map<string, Omit<OAuthAccessPrincipal, 'grant' | 'actor' | 'user'> & { grantId: string; rotatedFromId: string | null }>();
  const deviceCodes = new Map<string, Omit<OAuthDeviceRecord, 'grant' | 'client'> & {
    clientId: string; userCodeDigest: string; grantId: string | null; lastPolledAt: Date | null;
  }>();
  const clients = [oauthTestClient, otherClient, disabledClient];
  let actor = oauthTestActor;
  let now = start;
  let nextId = 0;
  const grantOf = (id: string): OAuthGrantRecord => {
    const grant = grants.get(id);
    if (grant === undefined) throw new Error(`No grant ${id}`);
    return grant;
  };
  const viewOf = (grant: OAuthGrantRecord): OAuthGrantView => {
    const client = clients.find((candidate) => candidate.id === grant.clientId);
    const issued = [...accessTokens.values()].filter((row) => row.grantId === grant.id).map((row) => row.createdAt.getTime());
    return {
      ...grant,
      client: { clientId: client?.clientId ?? 'unknown', name: client?.name ?? 'Unknown' },
      lastUsedAt: issued.length === 0 ? null : new Date(Math.max(...issued)),
    };
  };
  const bySelector = <T extends { selector: string }>(rows: Map<string, T>, selector: string): T | null =>
    [...rows.values()].find((row) => row.selector === selector) ?? null;
  type DeviceRow = typeof deviceCodes extends Map<string, infer R> ? R : never;
  const deviceRow = (id: string): DeviceRow => {
    const row = deviceCodes.get(id);
    if (row === undefined) throw new Error(`No device code ${id}`);
    return row;
  };
  const pending = (row: DeviceRow, at: Date): boolean => row.grantId === null && row.deniedAt === null && row.consumedAt === null && row.expiresAt > at;
  const deviceOf = (row: DeviceRow | null): OAuthDeviceRecord | null => {
    const client = clients.find((candidate) => candidate.id === row?.clientId);
    return row === null || client === undefined ? null : { ...row, client, grant: row.grantId === null ? null : grantOf(row.grantId) };
  };
  const unusedSuccessorOf = (id: string): OAuthUnusedSuccessor | null => {
    const refresh = [...refreshTokens.values()].find((row) => row.rotatedFromId === id && row.usedAt === null);
    const access = [...accessTokens.values()].find((row) => row.rotatedFromId === id && row.revokedAt === null && row.firstUsedAt === null);
    return refresh === undefined || access === undefined ? null : { refreshId: refresh.id, accessId: access.id, scopes: refresh.scopes };
  };
  const insertPair = ({ grantId, access, refresh }: Parameters<OAuthRepository['issueTokens']>[0], rotatedFromId: string | null): void => {
    accessTokens.set(access.id, { ...access, grantId, revokedAt: null, firstUsedAt: null, rotatedFromId });
    if (refresh !== null) refreshTokens.set(refresh.id, { ...refresh, grantId, usedAt: null, rotatedFromId });
  };

  const repository: OAuthRepository = {
    findClient: (clientId) => Promise.resolve(clients.find((client) => client.clientId === clientId) ?? null),
    createGrant: ({ grant, code }) => {
      grants.set(grant.id, { ...grant, revokedAt: null });
      codes.set(code.id, { ...code, grantId: grant.id, consumedAt: null });
      return Promise.resolve();
    },
    findCode: (selector) => {
      const row = bySelector(codes, selector);
      return Promise.resolve(row === null ? null : { ...row, grant: grantOf(row.grantId) });
    },
    consumeCode: (id, at) => {
      const row = codes.get(id);
      if (row === undefined || row.consumedAt !== null) return Promise.resolve(false);
      row.consumedAt = at;
      return Promise.resolve(true);
    },
    findRefreshToken: (selector) => {
      const row = bySelector(refreshTokens, selector);
      return Promise.resolve(row === null ? null : { ...row, grant: grantOf(row.grantId), unusedSuccessor: unusedSuccessorOf(row.id) });
    },
    useRefreshToken: (id, at) => {
      const row = refreshTokens.get(id);
      if (row === undefined || row.usedAt !== null) return Promise.resolve(false);
      row.usedAt = at;
      return Promise.resolve(true);
    },
    rotateRefreshToken: (id, successor, at, retryable) => {
      const row = refreshTokens.get(id);
      if (row === undefined || row.usedAt !== null || grantOf(successor.grantId).revokedAt !== null) return Promise.resolve(false);
      row.usedAt = at;
      insertPair(successor, retryable ? id : null);
      return Promise.resolve(true);
    },
    replaceUnusedSuccessor: (id, unused, successor, at) => {
      const access = accessTokens.get(unused.accessId);
      const refresh = refreshTokens.get(unused.refreshId);
      if (access === undefined || refresh === undefined || unusedSuccessorOf(id)?.refreshId !== unused.refreshId) return Promise.resolve(false);
      if (grantOf(successor.grantId).revokedAt !== null) return Promise.resolve(false);
      access.revokedAt = at;
      refresh.usedAt = at;
      insertPair(successor, id);
      return Promise.resolve(true);
    },
    findAccessPrincipal: (selector) => {
      const row = bySelector(accessTokens, selector);
      return Promise.resolve(row === null ? null : {
        ...row, grant: grantOf(row.grantId), actor, user: { id: OAUTH_TEST_USER, email: 'ada@example.test', name: 'Ada', emailVerified: true },
      });
    },
    useAccessToken: (id, at) => {
      const row = accessTokens.get(id);
      if (row === undefined || row.revokedAt !== null) return Promise.resolve(false);
      row.firstUsedAt ??= at;
      return Promise.resolve(true);
    },
    issueTokens: (pair) => {
      if (grantOf(pair.grantId).revokedAt !== null) return Promise.resolve(false);
      insertPair(pair, null);
      return Promise.resolve(true);
    },
    revokeGrant: (grantId, at) => {
      const grant = grantOf(grantId);
      if (grant.revokedAt === null) grants.set(grantId, { ...grant, revokedAt: at });
      return Promise.resolve();
    },
    revokeAccessToken: (id, at) => {
      const row = accessTokens.get(id);
      if (row !== undefined && row.revokedAt === null) row.revokedAt = at;
      return Promise.resolve();
    },
    createDeviceCode: ({ clientId, ...code }) => {
      if ([...deviceCodes.values()].some((row) => row.userCodeDigest === code.userCodeDigest)) return Promise.resolve(false);
      deviceCodes.set(code.id, { ...code, clientId, grantId: null, deniedAt: null, consumedAt: null, lastPolledAt: null });
      return Promise.resolve(true);
    },
    findDeviceCode: (selector) => Promise.resolve(deviceOf(bySelector(deviceCodes, selector))),
    findPendingDeviceCode: (digest, at) => Promise.resolve(deviceOf([...deviceCodes.values()].find((row) =>
      row.userCodeDigest === digest && pending(row, at)) ?? null)),
    pollDeviceCode: (id, approvedGrantId, at): Promise<OAuthDevicePoll> => {
      const row = deviceRow(id);
      const tooFast = row.lastPolledAt !== null && at.getTime() < row.lastPolledAt.getTime() + row.intervalSeconds * 1000;
      row.lastPolledAt = at;
      if (row.consumedAt !== null) return Promise.resolve({ status: 'replayed', grantId: row.grantId });
      if (tooFast) {
        row.intervalSeconds = Math.min(row.intervalSeconds + 5, 300);
        return Promise.resolve({ status: 'too_fast' });
      }
      if (approvedGrantId === null || row.grantId !== approvedGrantId) return Promise.resolve({ status: 'pending' });
      row.consumedAt = at;
      return Promise.resolve({ status: 'consumed' });
    },
    approveDeviceCode: (id, grant, at) => {
      const row = deviceRow(id);
      if (!pending(row, at)) return Promise.resolve(false);
      grants.set(grant.id, { ...grant, revokedAt: null });
      row.grantId = grant.id;
      return Promise.resolve(true);
    },
    denyDeviceCode: (id, at) => {
      const row = deviceRow(id);
      if (!pending(row, at)) return Promise.resolve(false);
      row.deniedAt = at;
      return Promise.resolve(true);
    },
    listGrantsForUser: (tenantId, userId) => Promise.resolve([...grants.values()]
      .filter((grant) => grant.tenantId === tenantId && grant.userId === userId)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .map(viewOf)),
    findGrantForUser: (tenantId, userId, grantId) => {
      const grant = grants.get(grantId);
      return Promise.resolve(grant?.tenantId === tenantId && grant.userId === userId ? viewOf(grant) : null);
    },
    revokeGrantAccessTokens: (grantId, at) => {
      for (const row of accessTokens.values()) if (row.grantId === grantId && row.revokedAt === null) row.revokedAt = at;
      return Promise.resolve();
    },
  };

  const settings: OAuthSettings = { issuer: OAUTH_TEST_ISSUER, crypto: fakeOAuthCrypto(), refreshRetryGrace: true };
  const deps: OAuthDeps = {
    oauth: repository,
    oauthSettings: settings,
    clock: { nowIso: () => now },
    ids: { nextId: () => `00000000-0000-4000-8000-${(nextId += 1).toString(16).padStart(12, '0')}` },
  };
  return {
    deps,
    settings,
    grants,
    accessTokens,
    deviceCodes,
    setNow: (iso: string) => { now = iso; },
    disableActor: () => { actor = { ...actor, disabledAt: '2026-12-19T00:00:00.000Z' }; },
  };
};
