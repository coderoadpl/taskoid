import { ok } from '@taskoid/domain';
import { DEFAULT_DB_PORT } from '#core/config.js';
import { catalogSnapshotSchema } from '#core/index.js';
import { createAuth } from '#adapters/auth/create-auth.js';
import { createDb } from '#adapters/db/client.js';
import type { OAuthRepository } from '#core/oauth-port.js';
import type { AppDeps } from './composition.js';

const auth = createAuth(
  createDb('node-postgres', `postgresql://user:pass@localhost:${String(DEFAULT_DB_PORT)}/taskoid_test`),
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

export const emptyOAuthRepository: OAuthRepository = {
  findClient: async () => null, createGrant: async () => {}, findCode: async () => null, consumeCode: async () => false,
  findRefreshToken: async () => null, useRefreshToken: async () => false, rotateRefreshToken: async () => false,
  replaceUnusedSuccessor: async () => false, findAccessPrincipal: async () => null, useAccessToken: async () => false,
  issueTokens: async () => false, revokeGrant: async () => {}, revokeAccessToken: async () => {},
  createDeviceCode: async () => false, findDeviceCode: async () => null, findPendingDeviceCode: async () => null,
  pollDeviceCode: async () => ({ status: 'pending' }), approveDeviceCode: async () => false, denyDeviceCode: async () => false,
  listGrantsForUser: async () => [], findGrantForUser: async () => null, revokeGrantAccessTokens: async () => {},
};

export const baseDeps = (): AppDeps => ({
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
  syncSnapshots: { read: async () => ({ seq: '0', workspace: null, projects: [], statuses: [], sections: [], labels: [], tasks: [],
    epics: [], epicBuckets: [], comments: [], taskRelations: [] }) },
  liveStream: null,
  trash: { list: async () => [] },
  maintenance: { purgeTrash: async () => ({ tasks: 0, projects: 0, labels: 0, epics: 0, comments: 0 }), purgeIdempotencyRecords: async () => {}, purgeExpiredOAuth: async () => ({ grants: 0, secrets: 0 }) },
  jobs: { enqueue: async () => {}, schedule: async () => {} },
  worker: { start: async () => {} },
  comments: { listByTask: async () => ({ items: [], next: null }) },
  tasks: { relations: async () => [], find: async () => null, listPageByTenant: async () => ({ items: [], next: null }), quickAddDirectory: async () => ({ projects: [], sections: [], labels: [], actors: [] }) },
  epics: { list: async () => [], find: async () => null, progress: async () => [] },
  overview: { read: async () => ({ projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [] }) },
  workLogs: { list: async () => ({ items: [], next: null }), find: async () => null, findBySession: async () => null, tasks: async () => [], events: async () => [], latestEventReceivedAt: async () => null, findEvent: async () => null, liveProject: async () => null, liveTask: async () => null, projectSensitivity: async () => null, eventData: async () => [], catalogVersion: async () => 0, replay: async () => ok(null), t3HostMappings: async () => [], findT3HostMapping: async () => null, writeT3HostMapping: async () => { throw new Error('Not used'); }, write: async () => { throw new Error('Not used'); }, recordReceipt: async () => { throw new Error('Not used'); } },
  agentFeed: { scanWorkLogs: async () => ({ items: [], last: null }), scanAudit: async () => ({ items: [], last: null }) },
  portfolio: { read: async () => ({ timezone: 'UTC', today: '2026-01-01', projects: [], epics: [], tasks: [], activity: [], ticks: [] }) },
  todos: {
    listByTenant: async () => [],
    create: async () => {},
  },
  cards: {
    listByTenant: async () => [],
    create: async () => {},
    updatePositions: async () => {},
  },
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
  users: {
    findByEmail: async () => null,
  },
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
    findBySlug: async () => null,
    createTenantWithOwner: async () => {
      throw new Error('not implemented in fake');
    },
    deleteTenant: async () => {
      throw new Error('not implemented in fake');
    },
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
