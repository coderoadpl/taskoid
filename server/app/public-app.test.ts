import { catalogSnapshotSchema } from '#core/index.js';
import { describe, expect, it } from 'vitest';

import { createAuth } from '#adapters/auth/create-auth.js';
import { createDb } from '#adapters/db/client.js';
import {
  looseEnvelopeSchema,
  publicTenantDiscoveryPath,
  publicTenantProfilePath,
} from '@taskoid/contract';
import { ok, tenantContentVersion, type Tenant } from '@taskoid/domain';

import { buildApp } from './app.js';
import type { AppDeps } from './composition.js';
import { emptyOAuthRepository } from './testing.js';

// A real Better Auth instance satisfies AppDeps.auth without a cast; its lazy pg
// pool opens no connection and no test here hits an auth route.
const auth = createAuth(
  createDb('node-postgres', 'postgresql://user:pass@localhost:5432/taskoid_test'),
  {
    secret: 'test-secret-value-that-is-at-least-32-chars',
    baseUrl: 'http://localhost',
    baseDomain: 'localhost',
    rateLimitEnabled: false,
    trustedProxies: [],
    trustedOrigins: [],
    secureCookies: false,
    email: { sendMail: async () => {} },
  },
);

const acme: Tenant = { id: 'tenant-acme', slug: 'acme', name: 'Acme Inc' };
const acmeVersion = tenantContentVersion(acme);

const depsWith = (findBySlug: AppDeps['tenants']['findBySlug']): AppDeps => ({
  auth,
  tailscaleOwner: null,
  catalog: { findLabel: async () => null, listLabels: async () => [], labelNameExists: async () => false, recordReceipt: async (_tenantId, _revision, _resultingIds, _request, response) => ({ ok: true, value: { response, replayed: false } }), findProject: async () => null, listProjects: async () => [], findChild: async () => null, listChildren: async () => [], replay: async () => ({ ok: true, value: null }), snapshot: async () => catalogSnapshotSchema.parse({ revision: 0, projects: [], statuses: [], sections: [] }), statusReferences: async () => 0, apply: async (plan) => ({ ok: true, value: { response: plan.response, replayed: false } }) },
  workspaces: { applyHumanActor: async (plan) => ({ ok: true, value: plan.result }), find: async () => null, findActor: async (tenantId, userId) => ({ id: '018f1234-5678-7000-8000-000000000001', tenantId, userId, displayName: userId, kind: 'human', agentKind: null, hostLabel: null, color: 'gray', disabledAt: null }), findInbox: async () => null, applyUpdate: async (plan) => ({ ok: true, value: { response: plan.response, replayed: false } }), applyProvision: async (plan) => ({ ok: true, value: { response: plan.response, replayed: false } }) },
  authPort: { getAuthenticatedUser: async () => null },
  apiTokens: {
    findPrincipal: async () => null, listForUser: async () => [], findForUser: async () => null, countExistingProjects: async () => 0,
    insert: async () => { throw new Error('Not used'); }, rotate: async () => { throw new Error('Not used'); }, revoke: async () => null, touch: async () => {}, selfIssue: async () => { throw new Error('Not used'); },
  },
  apiTokenSettings: null,
  oauth: emptyOAuthRepository,
  oauthSettings: null,
  oauthRateLimiter: null,
  isTrustedProxy: () => false,
  email: { sendMail: async () => {} },
  googleEnabled: false,
  signIn: { policy: 'open', together: false },
  audit: { list: async () => [], find: async () => null, latestFor: async () => null, caused: async () => [] },
  changes: { head: async () => '0', replay: async () => ({ head: '0', expired: false, rows: [] }) },
  syncSnapshots: { read: async () => { throw new Error('Public routes do not read sync snapshots'); } },
  liveStream: null,
  trash: { list: async () => [] },
  maintenance: { purgeTrash: async () => ({ tasks: 0, projects: 0, labels: 0, epics: 0, comments: 0 }), purgeIdempotencyRecords: async () => {}, purgeExpiredOAuth: async () => ({ grants: 0, secrets: 0 }) },
  jobs: { enqueue: async () => {}, schedule: async () => {} },
  worker: { start: async () => {} },
  comments: { listByTask: async () => ({ items: [], next: null }) },
  tasks: { relations: async () => [], find: async () => null, listPageByTenant: async () => ({ items: [], next: null }), quickAddDirectory: async () => ({ projects: [], sections: [], labels: [], actors: [] }) },
  epics: { list: async () => [], find: async () => null, progress: async () => [] },
  overview: { read: async () => ({ projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [] }) },
  agentFeed: { scanWorkLogs: async () => ({ items: [], last: null }), scanAudit: async () => ({ items: [], last: null }) },
  workLogs: { list: async () => ({ items: [], next: null }), find: async () => null, findBySession: async () => null, tasks: async () => [], events: async () => [], latestEventReceivedAt: async () => null, findEvent: async () => null, liveProject: async () => null, liveTask: async () => null, projectSensitivity: async () => null, eventData: async () => [], catalogVersion: async () => 0, replay: async () => ok(null), t3HostMappings: async () => [], findT3HostMapping: async () => null, writeT3HostMapping: async () => { throw new Error('Not used'); }, write: async () => { throw new Error('Not used'); }, recordReceipt: async () => { throw new Error('Not used'); } },
  portfolio: { read: async () => ({ timezone: 'UTC', today: '2026-01-01', projects: [], epics: [], tasks: [], activity: [], ticks: [] }) },
  todos: { listByTenant: async () => [], create: async () => {} },
  cards: { listByTenant: async () => [], create: async () => {}, updatePositions: async () => {} },
  members: {
    listByTenant: async () => [],
    findByEmail: async () => null,
    findByTenantAndId: async () => null,
    create: async () => {},
    update: async () => {},
    deleteByTenantAndId: async () => 0,
  },
  staff: {
    listByTenant: async () => [],
    findGrant: async () => null,
    grant: async () => {},
    revokeLastOwnerSafe: async () => 0,
  },
  users: { findByEmail: async () => null },
  tenantDomains: {
    findByDomain: async () => null,
    listVerifiedDomains: async () => [],
    listByTenant: async () => [],
    findAnyByDomain: async () => null,
    findByTenantAndDomain: async () => null,
    add: async (input) => input,
    setVerified: async () => null,
    removeByTenantAndDomain: async () => 0,
  },
  domainTarget: { cname: null, ip: null },
  domainPort: {
    provision: async () => ({ requiredDnsRecords: [] }),
    remove: async () => {},
    check: async () => ({ resolved: true, detail: 'noop', requiredDnsRecords: [] }),
  },
  tenants: {
    findById: async () => null,
    findBySlug,
    createTenantWithOwner: async () => {
      throw new Error('not implemented in fake');
    },
    deleteTenant: async () => {},
  },
  tenantAccess: {
    listTenantCreationGrants: async () => [],
    listTenantsForStaff: async () => [],
    findStaffGrant: async () => null,
    findMember: async () => null,
  },
  health: { pingDatabase: async () => true, migrationStatus: async () => ({ state: 'current', applied: 1, expected: 1 }) },
  backfills: {
    loadCheckpoint: async () => null,
    saveCheckpoint: async () => {},
    normalizeMemberEmails: async () => ({ processed: 0, nextCursor: null, done: true }),
  },
  backfillSecret: null,
  ids: { nextId: () => 'test-id' },
  clock: { nowIso: () => '2026-07-15T00:00:00.000Z' },
  baseDomain: 'localhost',
  publicProtocol: 'http:',
  tenantCreationMode: 'open',
  commitSha: 'test-sha',
});

const knownTenant = () => depsWith(async (slug) => (slug === 'acme' ? acme : null));

describe('public tenant profile group', () => {
  it('serves the versioned profile unauthenticated with the public cache header', async () => {
    const res = await buildApp(knownTenant()).request(publicTenantProfilePath('acme', acmeVersion), {
      headers: { origin: 'https://someone-elses-site.example' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe(
      'public, max-age=0, s-maxage=300, stale-while-revalidate=600',
    );
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body).toEqual({
      ok: true,
      data: { slug: 'acme', displayName: 'Acme Inc', contentVersion: acmeVersion },
    });
  });

  it('exposes no unsafe field (id, email, members) in the public body', async () => {
    const res = await buildApp(knownTenant()).request(publicTenantProfilePath('acme', acmeVersion));
    const raw = await res.text();
    expect(raw).not.toContain('tenant-acme');
    expect(raw).not.toContain('email');
  });

  it('answers the discovery route with slug + version under a short cache', async () => {
    const res = await buildApp(knownTenant()).request(publicTenantDiscoveryPath('acme'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe(
      'public, max-age=0, s-maxage=30, stale-while-revalidate=30',
    );
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body).toEqual({ ok: true, data: { slug: 'acme', contentVersion: acmeVersion } });
  });

  it('returns a non-cached not_found envelope for an unknown tenant', async () => {
    const res = await buildApp(knownTenant()).request(publicTenantProfilePath('ghost', acmeVersion));
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(false);
    if (!body.ok) {
      expect(body.code).toBe('not_found');
      expect(body.detail).not.toContain('ghost');
    }
  });

  it('rejects a malformed version key with a validation envelope (uncacheable)', async () => {
    const res = await buildApp(knownTenant()).request('/api/public/tenants/acme/v/BAD_KEY');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('rejects a malformed slug on both public routes (uncacheable validation)', async () => {
    for (const path of ['/api/public/tenants/ab', `/api/public/tenants/ab/v/${acmeVersion}`]) {
      const res = await buildApp(knownTenant()).request(path);
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('opens CORS on the public group (GET origin echoed as *)', async () => {
    const res = await buildApp(knownTenant()).request(publicTenantProfilePath('acme', acmeVersion), {
      headers: { origin: 'https://foreign.example' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('answers a CORS preflight (OPTIONS) on the public group', async () => {
    const res = await buildApp(knownTenant()).request(publicTenantProfilePath('acme', acmeVersion), {
      method: 'OPTIONS',
      headers: {
        origin: 'https://foreign.example',
        'access-control-request-method': 'GET',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('is shareable across hosts: same URL works on the apex and a tenant subdomain', async () => {
    for (const host of ['localhost', 'acme.localhost', 'shop.acme.com']) {
      const res = await buildApp(knownTenant()).request(
        publicTenantProfilePath('acme', acmeVersion),
        { headers: { host } },
      );
      expect(res.status).toBe(200);
    }
  });
});

describe('the authenticated surface stays closed', () => {
  it('keeps /api/health CORS-closed and no-store even with a foreign Origin', async () => {
    const res = await buildApp(knownTenant()).request('/api/health', {
      headers: { origin: 'https://foreign.example' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('does not open CORS on an authenticated /api/* route', async () => {
    const res = await buildApp(knownTenant()).request('/api/me', {
      headers: { origin: 'https://foreign.example' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});
