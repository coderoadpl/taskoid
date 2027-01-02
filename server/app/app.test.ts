import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { taskCatalogFixture } from '#core/testing/task-catalog.js';
import { fakeOAuthCrypto } from '#core/testing/oauth.js';
import { taskListItem } from '@taskoid/contract';
import { catalogFixture } from '#core/testing/project-catalog.js';
import { createOAuthFixture, oauthTestActor, oauthTestClient } from '#core/testing/oauth.js';
import { upsertWorkLog, writeEpic, writeLabel, writeProject, writeSection } from '#core/index.js';
import { writeRequest, serializeTestWrite } from '#core/testing/write.js';
import { baseDeps } from './testing.js';
import { readFileSync } from 'node:fs';

import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { z } from 'zod';

import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  API_PATHS,
  buildOpenApiDocument,
  publicCacheControl,
  API_ROUTES,
  PUBLIC_API_ROUTES,
  problemSchema,
  envelopeSchema,
  encodeCursor,
  healthLiveOutputSchema,
  healthOutputSchema,
  healthReadyOutputSchema,
  looseEnvelopeSchema,
  memberListOutputSchema,
  staffGrantOutputSchema,
  staffListOutputSchema,
  PAGE_LIMIT_DEFAULT,
  TENANT_HEADER,
  tasksListOutputSchema,
  tenantListOutputSchema,
} from '@taskoid/contract';
import type { AuthenticatedUser } from '#core/index.js';
import type { ApiTokenRecord } from '#core/api-token-port.js';
import { createApiTokenCrypto } from '#adapters/auth/api-token-crypto.js';
import type { PageRequest, Task, WorkLog } from '@taskoid/domain';
import { encodePublicId, ok } from '@taskoid/domain';

import { buildApp } from './app.js';
import type { AppDeps } from './composition.js';
import { APP_VERSION } from './version.js';
import * as observability from './observability.js';

afterEach(() => vi.restoreAllMocks());

const user: AuthenticatedUser = {
  sessionId: 'session-1',
  userId: 'user-1',
  email: 'demo@taskoid.test',
  name: 'Demo',
  emailVerified: true,
  authenticatedAt: '2026-07-15T00:00:00.000Z',
};

describe('buildApp routes', () => {
  it('answers an over-100KB POST with a payload_too_large problem', async () => {
    const oversized = JSON.stringify({ slug: 'a', name: 'x'.repeat(200 * 1024) });
    const res = await buildApp(baseDeps()).request(API_PATHS.tenants, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: oversized,
    });

    expect(res.status).toBe(413);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(false);
    if (!body.ok) expect(body.code).toBe('payload_too_large');
  });

  it('answers a malformed JSON body with a validation envelope', async () => {
    const deps = baseDeps();
    deps.authPort = { getAuthenticatedUser: async () => user };
    const res = await buildApp(deps).request(API_PATHS.tenants, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'this is not json at all',
    });

    expect(res.status).toBe(400);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(false);
    if (!body.ok) expect(body.code).toBe('validation');
  });

  it.each([
    ['open', [], true],
    ['staff', [], false],
    [
      'staff',
      [{ tenant: { id: 't1', slug: 'acme', name: 'Acme' }, staffRole: 'admin' }],
      true,
    ],
    ['closed', [], false],
  ] as const)('reports the tenant:create decision in %s mode', async (mode, memberships, allowed) => {
    const deps = baseDeps();
    deps.authPort = { getAuthenticatedUser: async () => user };
    deps.tenantCreationMode = mode;
    deps.tenantAccess.listTenantsForStaff = async () => [...memberships];
    deps.tenantAccess.listTenantCreationGrants = async () => [...memberships];

    const response = await buildApp(deps).request(API_PATHS.tenants);
    const body = envelopeSchema(tenantListOutputSchema).parse(await response.json());

    expect(body).toMatchObject({ ok: true, data: { canCreateTenant: allowed } });
  });

  it('resolves an unknown tenant header to a workspace_not_found error', async () => {
    const deps = baseDeps();
    deps.authPort = { getAuthenticatedUser: async () => user };
    const res = await buildApp(deps).request(API_PATHS.todos, {
      headers: { [TENANT_HEADER]: 'ghost-tenant' },
    });

    expect(res.status).toBe(404);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(false);
    if (!body.ok) expect(body.code).toBe('workspace_not_found');
  });

  it('reports a thrown dependency with the internal problem request id through onError', async () => {
    const capture = vi.spyOn(observability, 'captureServerException');
    const failure = new Error('database connection exploded');
    const deps = baseDeps();
    deps.health = {
      ...deps.health,
      pingDatabase: async () => {
        throw failure;
      },
    };
    const res = await buildApp(deps).request(API_PATHS.health);

    expect(res.status).toBe(500);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(false);
    if (!body.ok) {
      expect(body.code).toBe('internal');
      expect(body.requestId).toBe(res.headers.get('x-request-id'));
      expect(capture).toHaveBeenCalledExactlyOnceWith(failure, {
        appError: { code: 'internal', message: body.detail },
        identity: undefined,
        requestId: body.requestId,
      });
    }
  });

  it('sets the security baseline headers on API responses', async () => {
    const res = await buildApp(baseDeps()).request(API_PATHS.health);

    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const csp = res.headers.get('content-security-policy');
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('marks both success and error responses no-store', async () => {
    const successRes = await buildApp(baseDeps()).request(API_PATHS.health);
    expect(successRes.status).toBe(200);
    expect(successRes.headers.get('cache-control')).toBe('no-store');

    const errorRes = await buildApp(baseDeps()).request(API_PATHS.me);
    expect(errorRes.status).toBe(401);
    expect(errorRes.headers.get('cache-control')).toBe('no-store');
  });

  it('answers an unknown /api/* path with a not_found envelope, never a bare text/plain 404', async () => {
    const deps = baseDeps();
    deps.authPort = { getAuthenticatedUser: async () => user };
    const res = await buildApp(deps).request('/api/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(false);
    if (!body.ok) expect(body.code).toBe('not_found');
  });

  it('exposes the unauthenticated config flags (googleEnabled) without a session', async () => {
    const deps = baseDeps();
    deps.googleEnabled = true;
    const res = await buildApp(deps).request(API_PATHS.config);
    expect(res.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body).toMatchObject({ ok: true, data: { googleEnabled: true } });
  });

  it('reports a dormant sign-in block when no upstream provider is configured', async () => {
    const res = await buildApp(baseDeps()).request(API_PATHS.config);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body).toMatchObject({
      ok: true,
      data: { googleEnabled: false, signIn: { policy: 'open', together: false } },
    });
  });

  it('reports the configured sign-in policy and nothing else about the provider', async () => {
    const deps = baseDeps();
    deps.signIn = { policy: 'together-only', together: true };
    const res = await buildApp(deps).request(API_PATHS.config);
    expect(res.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(true);
    if (body.ok) expect(body.data).toEqual({ googleEnabled: false, emailEnabled: true, signIn: { policy: 'together-only', together: true } });
  });

  it('says when no mail transport is configured', async () => {
    const deps = baseDeps();
    deps.email = null;
    deps.signIn = { policy: 'closed-registration', together: false };
    const body = looseEnvelopeSchema.parse(await (await buildApp(deps).request(API_PATHS.config)).json());
    expect(body).toEqual({ ok: true, data: { googleEnabled: false, emailEnabled: false, signIn: { policy: 'closed-registration', together: false } } });
  });

  it('mounts the Vercel backfill route only with a secret and gates it on that secret', async () => {
    // No secret → the route is never registered, so the request falls through to
    // the authenticated /api/* middleware (401), not the backfill handler.
    const withoutSecret = baseDeps();
    const unmounted = await buildApp(withoutSecret).request(
      '/api/internal/backfills/members-email-normalize',
      { method: 'POST' },
    );
    expect(unmounted.status).toBe(401);

    const secret = 'a-strong-shared-secret-value-1234';
    const deps = baseDeps();
    deps.backfillSecret = secret;
    const app = buildApp(deps);

    // Missing/wrong secret header → unauthorized.
    const forbidden = await app.request('/api/internal/backfills/members-email-normalize', {
      method: 'POST',
    });
    expect(forbidden.status).toBe(401);
    for (const wrong of [secret.slice(0, -1), `${secret}x`, `${secret.slice(0, -1)}X`]) {
      const refused = await app.request('/api/internal/backfills/members-email-normalize', {
        method: 'POST',
        headers: { 'x-internal-secret': wrong },
      });
      expect(refused.status).toBe(401);
    }

    // Correct secret + a registered backfill → 200 with the batch progress.
    const okRes = await app.request('/api/internal/backfills/members-email-normalize', {
      method: 'POST',
      headers: { 'x-internal-secret': secret },
    });
    expect(okRes.status).toBe(200);
    const okBody = looseEnvelopeSchema.parse(await okRes.json());
    expect(okBody.ok).toBe(true);

    // Correct secret + an unknown backfill → not_found envelope.
    const unknown = await app.request('/api/internal/backfills/no-such-backfill', {
      method: 'POST',
      headers: { 'x-internal-secret': secret },
    });
    expect(unknown.status).toBe(404);
    const unknownBody = looseEnvelopeSchema.parse(await unknown.json());
    if (!unknownBody.ok) expect(unknownBody.code).toBe('not_found');
  });

  it('answers a wrong method on a known route (POST /api/me) with a not_found envelope', async () => {
    const deps = baseDeps();
    deps.authPort = { getAuthenticatedUser: async () => user };
    const res = await buildApp(deps).request(API_PATHS.me, { method: 'POST' });

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(false);
    if (!body.ok) expect(body.code).toBe('not_found');
  });

  it('reports the database as down when the health ping fails', async () => {
    const deps = baseDeps();
    deps.health = { ...deps.health, pingDatabase: async () => false };
    const res = await buildApp(deps).request(API_PATHS.health);

    expect(res.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(true);
    if (body.ok) {
      const health = healthOutputSchema.parse(body.data);
      expect(health.database).toBe('down');
      expect(health.sha).toBe('test-sha');
    }
  });

  it('liveness is 200 with attestation and never touches the database', async () => {
    const deps = baseDeps();
    deps.health = {
      ...deps.health,
      pingDatabase: async () => {
        throw new Error('the DB must not be pinged for liveness');
      },
    };
    const res = await buildApp(deps).request(API_PATHS.healthLive);

    expect(res.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(true);
    if (body.ok) {
      const live = healthLiveOutputSchema.parse(body.data);
      expect(live.sha).toBe('test-sha');
      expect(live.version).toBe(APP_VERSION);
    }
  });

  it('readiness is 200 with database up when the ping succeeds', async () => {
    const res = await buildApp(baseDeps()).request(API_PATHS.healthReady);

    expect(res.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(true);
    if (body.ok) {
      const ready = healthReadyOutputSchema.parse(body.data);
      expect(ready.database).toBe('up');
      expect(ready.sha).toBe('test-sha');
    }
  });

  it('readiness is a 503 unavailable envelope when the database is down', async () => {
    const deps = baseDeps();
    deps.health = { ...deps.health, pingDatabase: async () => false };
    const res = await buildApp(deps).request(API_PATHS.healthReady);

    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(false);
    if (!body.ok) expect(body.code).toBe('unavailable');
  });

  it('uses the bounded sample for readiness and compatibility, while liveness remains independent', async () => {
    const deps = baseDeps();
    const sample = vi.fn(async () => ({ database: 'down' as const }));
    deps.health = { ...deps.health, sample, pingDatabase: async () => { throw new Error('Legacy ping must not run'); } };
    const app = buildApp(deps);
    expect((await app.request(API_PATHS.healthReady)).status).toBe(503);
    const compat = await app.request(API_PATHS.health);
    expect(compat.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await compat.json());
    expect(body.ok && healthOutputSchema.parse(body.data).database).toBe('down');
    expect((await app.request(API_PATHS.healthLive)).status).toBe(200);
    expect(sample).toHaveBeenCalledTimes(2);
  });

  it('readiness is a 503 while migrations are pending and /api/health reports them at 200', async () => {
    const deps = baseDeps();
    const migrations = { state: 'pending' as const, applied: 29, expected: 31 };
    deps.health = { ...deps.health, migrationStatus: async () => migrations };
    const ready = await buildApp(deps).request(API_PATHS.healthReady);
    expect(ready.status).toBe(503);
    const problem = looseEnvelopeSchema.parse(await ready.json());
    expect(problem).toMatchObject({ ok: false, code: 'unavailable', detail: 'Database schema is behind: 29 of 31 migrations applied', details: { migrations } });

    const health = await buildApp(deps).request(API_PATHS.health);
    expect(health.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await health.json());
    expect(body.ok && healthOutputSchema.parse(body.data).migrations).toEqual(migrations);
  });

  it.each(['current', 'ahead', 'unknown'] as const)('readiness stays 200 with %s migrations', async (state) => {
    const deps = baseDeps();
    deps.health = { ...deps.health, migrationStatus: async () => ({ state, applied: 31, expected: 31 }) };
    const res = await buildApp(deps).request(API_PATHS.healthReady);
    expect(res.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok && healthReadyOutputSchema.parse(body.data).migrations?.state).toBe(state);
  });

  it('skips the migration read when the database is down', async () => {
    const deps = baseDeps();
    const migrationStatus = vi.fn(async () => ({ state: 'current' as const, applied: 1, expected: 1 }));
    deps.health = { pingDatabase: async () => false, migrationStatus };
    const body = looseEnvelopeSchema.parse(await (await buildApp(deps).request(API_PATHS.health)).json());
    expect(body.ok && healthOutputSchema.parse(body.data)).toEqual({ status: 'ok', version: APP_VERSION, sha: 'test-sha', database: 'down' });
    expect(migrationStatus).not.toHaveBeenCalled();
  });

  const acme = { id: 't-acme', slug: 'acme', name: 'Acme Inc' };
  const asStaff = (): AppDeps => {
    const deps = baseDeps();
    const f = taskCatalogFixture();
    const actorId = '018f1234-5678-7000-8000-000000000001';
    f.state.actors = [{ id: actorId, disabledAt: null }];
    f.state.projects = f.state.projects.map((p) => ({ ...p, tenantId: acme.id }));
    f.state.statuses = f.state.statuses.map((p) => ({ ...p, tenantId: acme.id }));
    deps.catalog = { ...f.deps.catalog, snapshot: async () => f.state };
    deps.authPort = { getAuthenticatedUser: async () => user };
    deps.tenants = { ...deps.tenants, findBySlug: async () => acme };
    deps.tenantAccess = {
      ...deps.tenantAccess,
      findStaffGrant: async () => ({ tenant: acme, staffRole: 'owner' }),
    };
    return deps;
  };

  const openApiDocument = buildOpenApiDocument(APP_VERSION);
  const openApiSchemaId = 'urn:taskoid:test:openapi';
  const openApiValidator = new Ajv2020({ strict: true, inlineRefs: false });
  addFormats(openApiValidator);
  openApiValidator.addKeyword('components');
  openApiValidator.addSchema({ $id: openApiSchemaId, components: openApiDocument.components });
  const rewriteValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rewriteValue);
    if (typeof value !== 'object' || value === null) return value;
    return rewriteSchema(Object.fromEntries(Object.entries(value)));
  };
  const rewriteSchema = (schema: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(schema).map(([k, v]) => [
        k,
        k === '$ref' && typeof v === 'string' && v.startsWith('#/components/') ? `${openApiSchemaId}${v}` : rewriteValue(v),
      ]),
    );
  const compiledSchemas = new Map<string, ValidateFunction>();
  const compileSchema = (schema: Record<string, unknown>): ValidateFunction => {
    const key = JSON.stringify(schema);
    const cached = compiledSchemas.get(key);
    if (cached) return cached;
    const validate = openApiValidator.compile(rewriteSchema(schema));
    compiledSchemas.set(key, validate);
    return validate;
  };

  it.each(Object.entries({ ...API_ROUTES, ...PUBLIC_API_ROUTES }).filter(([, route]) => route.path.startsWith('/api/v1/')))
  ('OpenAPI validates requests and real success and error responses for %s', async (name, route) => {
    const deps = asStaff();
    deps.ids = { nextId: () => '018f1234-5678-7000-8000-000000000001' };
    deps.workspaces.find = async () => ({ id: deps.ids.nextId(), tenantId: acme.id, slug: acme.slug, name: acme.name, timezone: 'UTC', weekStart: 1, locale: 'en', createdAt: '2026-07-15T00:00:00.000Z' });
    deps.workspaces.findInbox = async () => ({ id: deps.ids.nextId(), tenantId: acme.id, name: 'Inbox', key: 'INB' });
    deps.workspaces.findActor = async () => ({ id: '018f1234-5678-7000-8000-000000000001', tenantId: acme.id, userId: user.userId, displayName: user.name, kind: 'human', agentKind: null, hostLabel: null, color: 'gray', disabledAt: null });
    deps.tasks.listPageByTenant = async () => ({ items: [taskFixture({
      id: '018f1234-5678-7000-8000-000000000001', tenantId: acme.id,
      title: 'Task', createdBy: user.userId, createdAt: '2026-07-15T00:00:00.000Z',
    })], next: null });
    const fixture = catalogFixture();
    fixture.ctx.identity.tenantId = acme.id;
    if (fixture.ctx.identity.actor) fixture.ctx.identity.actor.tenantId = acme.id;
    fixture.state.actors = [{ id: '018f1234-5678-7000-8000-000000000001', disabledAt: null }];
    await writeProject(fixture.ctx, 'create', null, { key: 'BASE', name: 'Base' }, fixture.deps, writeRequest, serializeTestWrite);
    const projectId = fixture.publicId('prj', fixture.state.projects[0]?.id);
    await writeSection(fixture.ctx, 'create', null, { projectId, name: 'Base' }, fixture.deps, writeRequest, serializeTestWrite);
    const sectionId = fixture.publicId('sec', fixture.state.sections[0]?.id);
    const statusId = fixture.publicId('sts', fixture.state.statuses.find((s) => s.name === 'Review')?.id);
    const storedTask = taskFixture({ tenantId: acme.id });
    deps.tasks.find = async () => ({ task: storedTask, labels: [] });
    const commentId = fixture.deps.ids.nextId();
    const comment = { id: commentId, taskId: storedTask.id, authorActorId: '018f1234-5678-7000-8000-000000000001', tenantId: acme.id,
      kind: 'note' as const, body: 'Initial comment', createdAt: deps.clock.nowIso(), editedAt: null, deletedAt: name === 'commentRestore' ? deps.clock.nowIso() : null, version: 1 };
    fixture.state.commentTask = { id: storedTask.id, projectId: storedTask.projectId };
    fixture.state.comment = name === 'commentCreate' ? null : comment;
    deps.comments.listByTask = async () => ({ items: [comment], next: null });
    if (name === 'tasksCreate') fixture.state.projects = fixture.state.projects.map((p) => ({ ...p, isInbox: true }));
    await writeLabel(fixture.ctx, 'create', null, { name: 'Base' }, fixture.deps, writeRequest, serializeTestWrite);
    const labelId = fixture.publicId('lbl', fixture.state.labels[0]?.id);
    await writeEpic(fixture.ctx, 'create', null, { name: 'Base' }, { ...fixture.deps, epics: deps.epics }, writeRequest, serializeTestWrite);
    const epicId = fixture.publicId('epc', fixture.state.epics[0]?.id);
    if (name === 'epicRestore') fixture.state.epics = fixture.state.epics.map((e) => ({ ...e, deletedAt: '2026-11-23T00:00:00.000Z' }));
    if (name === 'epicReopen') fixture.state.epics = fixture.state.epics.map((e) => ({ ...e, state: 'completed', completedAt: '2026-11-23T00:00:00.000Z' }));
    deps.epics = { list: async () => fixture.state.epics.filter((e) => e.deletedAt === null), find: async () => fixture.state.epics[0] ?? null, progress: async () => [] };
    deps.catalog = fixture.deps.catalog;
    deps.ids = fixture.deps.ids;
    if (['taskUpdate', 'taskComplete', 'taskCancel', 'taskReopen', 'taskDelete', 'taskRestore', 'tasksBulk', 'auditRevert', 'taskRelationCreate', 'taskRelationDelete', 'taskImportedAuditEvents'].includes(name)) {
      const project = fixture.state.projects[0];
      const status = fixture.state.statuses.find((s) => s.category === (name === 'taskReopen' ? 'completed' : 'unstarted'));
      if (!project || !status) throw new Error('Missing task catalog');
      fixture.state.tasks.push(taskFixture({ projectId: project.id, statusId: status.id, statusCategory: status.category, tenantId: acme.id,
        ...(name === 'taskRestore' ? { deletedAt: '2026-11-23T00:00:00.000Z', deletionId: '018f1234-5678-7000-8000-00000000d001' } : {}),
        ...(name === 'auditRevert' ? { title: 'Changed', version: 2 } : {}) }));
    }
    const otherTaskId = fixture.deps.ids.nextId();
    const relationId = fixture.deps.ids.nextId();
    if (name.startsWith('taskRelation')) {
      const workspaceId = fixture.state.workspaceId;
      const base = fixture.state.tasks[0] ?? storedTask;
      if (!workspaceId) throw new Error('Missing workspace');
      fixture.state.tasks.push({ ...base, workspaceId, id: otherTaskId, ref: 'INB-2' });
      const relation = { id: relationId, kind: 'blocks' as const, fromTaskId: base.id, toTaskId: otherTaskId, workspaceId, createdByActorId: base.createdByActorId, createdAt: base.createdAt };
      fixture.state.relations = name === 'taskRelationCreate' ? [] : [relation];
      deps.tasks.relations = async () => fixture.state.relations.map((edge) => ({ taskId: base.id, relation: edge, other: fixture.state.tasks[fixture.state.tasks.length - 1] ?? base }));
    }
    if (name === 'projectRestore') fixture.state.projects = fixture.state.projects.map((p) => ({ ...p, deletedAt: '2026-11-23T00:00:00.000Z' }));
    if (name === 'labelRestore') fixture.state.labels = fixture.state.labels.map((l) => ({ ...l, deletedAt: '2026-11-23T00:00:00.000Z' }));
    const revertedTask = fixture.state.tasks[0];
    const auditEventId = '018f1234-5678-7000-8000-00000000a001';
    if (name === 'auditRevert' && revertedTask) deps.audit.find = async () => ({
      id: auditEventId, tenantId: acme.id, seq: '1', at: '2026-11-23T00:00:00.000Z', actorUserId: user.userId, actorId: '018f1234-5678-7000-8000-000000000001',
      tokenId: null, sessionId: null, host: null, source: 'api', requestId: 'request', idempotencyKey: null, planId: null, revertedEventId: null,
      entityType: 'task', entityId: fixture.publicId('tsk', revertedTask.id), action: 'task.update',
      changes: [{ field: 'title', before: 'Original', after: 'Changed' }, { field: 'version', before: 1, after: 2 }],
    });
    const workLogRows: WorkLog[] = [];
    deps.workLogs = {
      ...deps.workLogs, find: async () => { const log = workLogRows.at(-1); return log ? { log, sensitive: false, readSensitive: false } : null; },
      liveProject: async () => ({ sensitive: false }), liveTask: async () => ({ projectId: storedTask.projectId, sensitive: false }),
      write: async (plan) => { workLogRows.push(...plan.rows); return ok({ response: plan.response, replayed: false }); },
      recordReceipt: async (_tenant, _log, _write, _request, response) => ok({ response, replayed: false }),
      t3HostMappings: async () => (name === 't3HostMappingDelete' ? [{ host: 'mac', environmentId: 'env-0', version: 1, updatedAt: '2026-11-23T00:00:00.000Z' }] : []),
      findT3HostMapping: async () => (name === 't3HostMappingDelete' ? { mapping: { host: 'mac', environmentId: 'env-0', version: 1, updatedAt: '2026-11-23T00:00:00.000Z' }, deleted: false } : null),
      writeT3HostMapping: async (plan) => ok({ response: plan.response, replayed: false }),
    };
    if (name.startsWith('workLog') && name !== 'workLogUpsert') await upsertWorkLog(fixture.ctx, 'codex', 'session-1', { host: 'mac', projectId }, deps, writeRequest, serializeTestWrite);
    const tokenId = '018f1234-5678-7000-8000-00000000e001';
    const tokenRecord: ApiTokenRecord = {
      id: tokenId, tenantId: acme.id, userId: user.userId, actorId: '018f1234-5678-7000-8000-000000000001', name: 'CLI', kind: 'personal',
      env: 'self', selector: 'a'.repeat(24), secretDigest: 'b'.repeat(64), pepperVersion: 1, scopes: ['tasks:read', 'tasks:create'],
      projectAccess: { mode: 'all_including_future' }, agent: null, createdAt: new Date('2026-07-01T00:00:00.000Z'),
      expiresAt: new Date('2026-09-01T00:00:00.000Z'), lastUsedAt: null, revokedAt: null, rotatedFromId: null,
    };
    if (name.startsWith('token')) {
      deps.apiTokenSettings = { crypto: createApiTokenCrypto('self', { current: 1, peppers: new Map([[1, 'app-test-pepper-at-least-thirty-two-chars']]) }), maxDays: 365 };
      deps.apiTokens = {
        ...deps.apiTokens, listForUser: async () => [tokenRecord], findForUser: async (_tenant, _user, id) => (id === tokenId ? tokenRecord : null),
        insert: async (token) => ok({ ...tokenRecord, ...token, agent: null, lastUsedAt: null, revokedAt: null, rotatedFromId: null, actorId: tokenRecord.actorId }),
        rotate: async (rotation) => ok({ ...tokenRecord, ...rotation.successor, agent: null, lastUsedAt: null, revokedAt: null, rotatedFromId: tokenId, actorId: tokenRecord.actorId }),
        revoke: async (_tenant, _user, _id, now) => ({ ...tokenRecord, revokedAt: now }),
        selfIssue: async (issue) => ok({ ...tokenRecord, ...issue.token, agent: null, lastUsedAt: null, revokedAt: null, rotatedFromId: null, actorId: issue.token.actor.actorId }),
      };
    }
    const oauthSelector = 'f'.repeat(24);
    const oauthSecret = 'S'.repeat(43);
    if (name === 'tokenSelfIssue') {
      const crypto = fakeOAuthCrypto();
      const actorId = '018f1234-5678-7000-8000-000000000001';
      const grant = { id: '018f1234-5678-7000-8000-00000000f001', clientId: 'client', tenantId: acme.id, userId: user.userId, actorId, scopes: ['tasks:read' as const, 'pat:issue' as const], resource: 'api' as const, createdAt: new Date('2026-07-01T00:00:00.000Z'), revokedAt: null };
      deps.oauthSettings = { issuer: 'http://localhost', crypto, refreshRetryGrace: false };
      deps.oauth = {
        ...deps.oauth,
        findAccessPrincipal: async () => ({
          id: '018f1234-5678-7000-8000-00000000f002', grant, selector: oauthSelector, secretDigest: crypto.digest('access', 1, oauthSelector, oauthSecret) ?? '', pepperVersion: 1,
          createdAt: grant.createdAt, expiresAt: new Date('2099-01-01T00:00:00.000Z'), revokedAt: null, firstUsedAt: grant.createdAt, scopes: grant.scopes,
          actor: { id: actorId, tenantId: acme.id, userId: user.userId, displayName: user.name, kind: 'human', agentKind: null, hostLabel: null, color: 'gray', disabledAt: null },
          user: { id: user.userId, email: user.email, name: user.name, emailVerified: true },
        }),
      };
    }
    const grantId = '018f1234-5678-7000-8000-00000000a001';
    const withOAuth = (target: AppDeps): AppDeps => {
      if (!name.startsWith('oauthGrant')) return target;
      const oauthFixture = createOAuthFixture();
      oauthFixture.grants.set(grantId, {
        id: grantId, clientId: oauthTestClient.id, tenantId: acme.id, userId: user.userId, actorId: oauthTestActor.id, scopes: ['tasks:read'],
        resource: 'api', createdAt: new Date('2026-12-01T00:00:00.000Z'), revokedAt: null,
      });
      return { ...target, oauth: oauthFixture.deps.oauth, oauthSettings: oauthFixture.deps.oauthSettings };
    };
    Object.assign(deps, withOAuth(deps));
    const catalogInputs: Record<string, unknown> = {
      tokenCreate: { name: 'CLI', scopes: ['tasks:read'], projectAccess: { mode: 'all_including_future' } }, tokenSelfIssue: { name: 'CLI' }, tokenRotate: { overlapSeconds: 60 }, tokenRevoke: { reason: 'Rotated out' },
      workLogUpsert: { host: 'mac', projectId }, workLogUpdate: { title: 'Updated' }, workLogLinkTask: { relation: 'primary' },
      workLogEvent: { eventName: 'turn.completed', sourceEventId: 'event-1' }, workLogRoute: { projectId },
      workLogLinkThread: { url: 'https://app.t3.codes/threads/env-1/thread-1' }, t3HostMappingPut: { environmentId: 'env-1' }, t3HostMappingDelete: {},
      taskUpdate: { title: 'Updated' }, taskComplete: {}, taskCancel: {}, taskReopen: {},
      commentCreate: { body: 'Markdown' }, commentUpdate: { body: 'Edited' }, commentDelete: {}, commentRestore: {},
      taskRelationCreate: { kind: 'blocks', taskId: fixture.publicId('tsk', otherTaskId) }, taskRelationDelete: {},
      taskImportedAuditEvents: { events: [{ sourceId: 'source-1', at: '2025-01-01T00:00:00Z', text: '🤖 note' }] },
      labelCreate: { name: 'New' }, labelUpdate: { name: 'Updated' }, labelDelete: {},
      projectCreate: { key: 'NEW', name: 'New' }, projectUpdate: { name: 'Updated' }, projectDelete: {}, projectArchive: {}, projectUnarchive: {}, projectRestore: {}, labelRestore: {},
      taskDelete: {}, taskRestore: {}, auditRevert: {}, tasksQuick: { text: 'Kupić uszczelkę jutro o 10 p2' }, tasksBulk: { ops: [{ clientItemId: 'first', op: 'update', id: 'INB-1', input: { title: 'Bulk' } }] },
      statusCreate: { projectId, name: 'New', category: 'started' }, statusUpdate: { name: 'Updated' }, statusDelete: {},
      sectionCreate: { projectId, name: 'New' }, sectionUpdate: { name: 'Updated' }, sectionDelete: {}, sectionArchive: {},
      epicBatch: { proposals: [{ key: 'todoist:v1:epic:one', name: 'One', projectId }] }, epicCreate: { name: 'New' }, epicUpdate: { name: 'Updated' }, epicDelete: {}, epicStart: {}, epicComplete: {}, epicCancel: {}, epicReopen: {}, epicRestore: {},
    };
    const catalogId = name.startsWith('oauthGrant') ? grantId : name.startsWith('token') ? encodePublicId('tok', tokenId) ?? '' : name === 'workLogUpsert' ? 'session-1' : name.startsWith('t3HostMapping') ? 'mac' : name.startsWith('workLog') ? fixture.publicId('wl', workLogRows[0]?.id) : name === 'auditRevert' ? encodePublicId('aud', auditEventId) ?? '' : name === 'commentCreate' ? 'INB-1' : name.startsWith('comment') ? encodePublicId('cmt', commentId) ?? '' : name.startsWith('task') ? 'INB-1' : name.startsWith('label') ? labelId : name.startsWith('epic') ? epicId : name.startsWith('project') ? projectId : name.startsWith('status') ? statusId : sectionId;
    const operation = openApiDocument.paths[route.path.replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}')]?.[route.method.toLowerCase()];
    expect(operation?.operationId).toBe(name);
    const singleResource = ['taskGet', 'tasksCreate', 'taskUpdate', 'taskComplete', 'taskCancel', 'taskReopen', 'taskDelete', 'taskRestore'].includes(name)
      || /^(label|project|status|section|epic|comment)(Get|Create|Update|Delete|Archive|Unarchive|Restore|Start|Complete|Cancel|Reopen)$/.test(name)
      || /^workLog(Get|Upsert|Update|LinkTask|LinkThread|Event|Route)$/.test(name)
      || name === 't3HostMappingPut';
    const check =async (response: Response, status: number, preview = false) => {
      expect(response.status).toBe(status);
      const mediaType = response.headers.get('content-type')?.split(';')[0] ?? '';
      const schema = operation?.responses[String(status)]?.content[mediaType]?.schema;
      if (!schema) throw new Error(`Missing OpenAPI response schema for ${name}: ${status} ${mediaType}`);
      const validate = compileSchema(schema);
      const body: unknown = await response.json();
      expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
      const object = z.record(z.string(), z.unknown()).parse(body);
      expect(validate({ ...object, futureField: 'additive' })).toBe(true);
      if (status === 200 && name === 'tasksCreate' && !preview) {
        const data = z.object({ data: z.object({ task: z.record(z.string(), z.unknown()) }) }).parse(body).data;
        expect(validate({ ...object, data: { ...data, task: { ...data.task, futureField: true } } })).toBe(true);
        for (const id of ['018f1234-5678-7000-8000-000000000001', 'not-an-id']) {
          expect(validate({ ...object, data: { ...data, task: { ...data.task, id } } })).toBe(false);
        }
      }
      if (status === 200 && /^(status|section)/.test(name) && singleResource && !preview && 'contract' in route) {
        const { version, ...legacy } = z.object({ version: z.number() }).passthrough().parse(object['data']);
        expect(version).toBeGreaterThan(0);
        expect(route.contract.output.safeParse(legacy).success).toBe(true);
        expect(validate({ ...object, data: legacy })).toBe(true);
      }
      expect(validate({ unexpected: true })).toBe(false);
      if (name !== 'openapi' || status >= 400) expect(response.headers.get('cache-control')).toBe('no-store');
      if (status === 200 && singleResource && !preview) {
        const version = z.union([z.object({ version: z.number() }), z.object({ task: z.object({ version: z.number() }) }), z.object({ epic: z.object({ version: z.number() }) }), z.object({ comment: z.object({ version: z.number() }) }), z.object({ workLog: z.object({ version: z.number() }) }), z.object({ mapping: z.object({ version: z.number() }) })]).parse(object['data']);
        expect(response.headers.get('etag')).toBe('"' + ('version' in version ? version.version : 'task' in version ? version.task.version : 'comment' in version ? version.comment.version : 'workLog' in version ? version.workLog.version : 'mapping' in version ? version.mapping.version : version.epic.version) + '"');
        expect(operation?.responses['200']?.headers).toHaveProperty('ETag');
        expect(operation?.responses['200']?.headers).toHaveProperty('Cache-Control');
      }
      else expect(response.headers.get('etag')).toBeNull();
      expect(response.headers.get('last-modified')).toBeNull();
      expect(response.status).not.toBe(304);
    };
    const request = (app: ReturnType<typeof buildApp>, path: string, init: { method: string; headers: Record<string, string>; body?: string }, valid = true) => {
      const checks: boolean[] = [];
      const inputSchema = operation?.requestBody?.content['application/json'].schema;
      if (inputSchema) {
        const validate = compileSchema(inputSchema);
        const input: unknown = init.body === undefined ? undefined : JSON.parse(init.body);
        checks.push(validate(input));
      }
      const query = new URL(path, 'http://localhost').searchParams;
      for (const parameter of operation?.parameters ?? []) {
        if (parameter.in !== 'query') continue;
        const value = query.get(parameter.name);
        if (value === null) {
          checks.push(!parameter.required);
          continue;
        }
        const type = parameter.schema['type'];
        checks.push(compileSchema(parameter.schema)(type === 'integer' || type === 'number' ? Number(value) : value));
      }
      expect(checks.every(Boolean), `${name} request schema validation`).toBe(valid);
      return app.request(path, init);
    };
    const init = {
      method: route.method, headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json', ...(name === 'tokenSelfIssue' ? { authorization: `Bearer tkat_${oauthSelector}_${oauthSecret}` } : {}) },
      ...(route.method === 'GET' ? {} : { body: JSON.stringify(catalogInputs[name] ?? (name === 'workspaceUpdate' ? { locale: 'pl' } : { title: 'Task' })) }),
    };
    const routeQueries: Record<string, string> = {
      tasks: `?limit=1&cursor=${encodeCursor({ createdAt: '2026-07-15T00:00:00.000Z', id: '018f1234-5678-7000-8000-000000000001' })}`,
      statuses: `?projectId=${projectId}`,
      sections: `?projectId=${projectId}`,
      portfolio: '?from=2026-11-01&to=2026-11-30',
    };
    const path = route.path.replace(':id', catalogId).replace(':relationId', fixture.publicId('rel', relationId)).replace(':agentKind', 'codex').replace(':taskId', fixture.publicId('tsk', storedTask.id)) + (routeQueries[name] ?? '');
    const state = structuredClone(fixture.state);
    const response = await request(buildApp(deps), path, init);
    const etag = response.headers.get('etag');
    await check(response, 200);
    const restore = () => { Object.assign(fixture.state, structuredClone(state)); fixture.writes.length = 0; };
    for (const validator of [etag ?? '"1"', '*']) {
      restore();
      await check(await request(buildApp(deps), path, { ...init, headers: { ...init.headers, 'If-None-Match': validator } }), 200);
    }
    if (route.method !== 'GET' && 'contract' in route && 'query' in route.contract && 'dryRun' in route.contract.query.shape) {
      restore();
      await check(await request(buildApp(deps), path + '?dryRun=true', { ...init, headers: { ...init.headers, 'If-None-Match': '*' } }), 200, true);
    }
    restore();
    if (name === 'openapi') {
      const publicApp = buildApp(baseDeps());
      const stringify = JSON.stringify;
      vi.spyOn(JSON, 'stringify').mockImplementation((value, replacer, space) => {
        if (typeof value === 'object' && value !== null && 'openapi' in value) throw new Error('serialization failed');
        return stringify(value, replacer, space);
      });
      await check(await request(publicApp, route.path, init), 500);
    } else {
      const brokenRead = withOAuth(asStaff());
      brokenRead.workspaces.findActor = async () => { throw new Error('Actor read failed'); };
      await check(await request(buildApp(brokenRead), path, init), 500);
      await check(await request(buildApp(withOAuth(baseDeps())), path, init), 401);
      await check(await request(buildApp(deps), path, { ...init, headers: { 'content-type': 'application/json' } }), 403);
      if (name === 'taskRelationDelete') await check(await request(buildApp(deps), path, { ...init, body: JSON.stringify({ extra: true }) }), 400);
      else if (name === 'oauthGrantRevoke') await check(await request(buildApp(deps), route.path.replace(':id', 'not-a-grant'), init), 404);
      else if (route.method !== 'GET' || ('contract' in route && 'query' in route.contract)) await check(await request(buildApp(deps), route.path + (route.method !== 'GET' ? '' : name === 'workLogGet' ? '?sourceEventId=' : name === 'overview' ? '?projectId=bad' : '?limit=0'), {
        ...init, ...(route.method === 'GET' ? {} : { body: JSON.stringify({ title: '' }) }),
      }, false), 400);
      if (name === 'tasksCreate') {
        await check(await request(buildApp(deps), route.path, { ...init, body: JSON.stringify({ title: ' ' }) }, false), 400);
      }
    }
  });

  it('publishes the committed OpenAPI object without auth, with open CORS and bounded public caching', async () => {
    const deps = baseDeps();
    deps.authPort.getAuthenticatedUser = async () => { throw new Error('Public route must not resolve identity'); };
    const app = buildApp(deps);
    const response = await app.request(API_PATHS.openapi, { headers: { origin: 'https://example.org' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('cache-control')).toBe(publicCacheControl('discovery'));
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('etag')).toBeNull();
    expect(response.headers.get('last-modified')).toBeNull();
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(await response.json()).toEqual(JSON.parse(readFileSync(new URL('../../packages/contract/openapi.json', import.meta.url), 'utf8')));
    const conditional = await app.request(API_PATHS.openapi, { headers: { 'if-none-match': '*' } });
    expect(conditional.status).toBe(200);
    const preflight = await app.request(API_PATHS.openapi, { method: 'OPTIONS', headers: { origin: 'https://example.org', 'access-control-request-method': 'GET' } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET');
  });

  it('publishes the same OpenAPI object at the root /openapi.json without auth', async () => {
    const deps = baseDeps();
    deps.authPort.getAuthenticatedUser = async () => { throw new Error('Public route must not resolve identity'); };
    const app = buildApp(deps);
    const response = await app.request('/openapi.json', { headers: { origin: 'https://example.org' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('cache-control')).toBe(publicCacheControl('discovery'));
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toEqual(await (await app.request(API_PATHS.openapi)).json());
    const preflight = await app.request('/openapi.json', { method: 'OPTIONS', headers: { origin: 'https://example.org', 'access-control-request-method': 'GET' } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET');
  });

  it('serves /llms.txt as markdown with same-origin links, the live MCP server, the sign-in options and the agent CLI commands', async () => {
    const deps = baseDeps();
    deps.authPort.getAuthenticatedUser = async () => { throw new Error('Public route must not resolve identity'); };
    const response = await buildApp(deps).request('/llms.txt', { headers: { origin: 'https://example.org' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe(publicCacheControl('discovery'));
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    const body = await response.text();
    expect(body.startsWith('# Taskoid\n\n> ')).toBe(true);
    for (const expected of [
      '(/openapi.json)', `(${API_PATHS.openapi})`, '(/llms.txt)',
      '`taskoid schema <command>`', '`taskoid status`', '`taskoid doctor [--server]`',
      '`POST /mcp`', '`taskoid mcp`', '`taskoid login`', '`taskoid login --device`', '`taskoid login --token`',
      '`taskoid token create --name <name> --scope <scope...>`', '`--self-issue`', '`pat:issue`',
      '`/.well-known/oauth-authorization-server`', '`/.well-known/oauth-protected-resource`', '`/.well-known/oauth-protected-resource/mcp`',
    ]) expect(body).toContain(expected);
    expect([...body.matchAll(/\]\(([^)]+)\)/gu)].map((match) => match[1])).toEqual(['/openapi.json', API_PATHS.openapi, '/llms.txt']);
    expect(body.match(/^## .+$/gmu)).toEqual(['## API', '## MCP', '## Authentication', '## CLI']);
    expect(body).not.toMatch(/planned|not served|github\.com/iu);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('keeps unsupported OpenAPI %s requests CORS-closed', async (method) => {
    const response = await buildApp(baseDeps()).request(API_PATHS.openapi, {
      method, headers: { origin: 'https://example.org' },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('returns dry-run previews without apply and validates declared write metadata', async () => {
    const deps = asStaff();
    deps.ids = { nextId: () => '018f1234-5678-7000-8000-000000000001' };
    const apply = vi.spyOn(deps.catalog, 'apply');
    const app = buildApp(deps);
    const request = { method: 'POST', headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Preview' }) };
    const preview = await app.request(API_PATHS.tasks + '?dryRun=true', request);
    expect(await preview.json()).toMatchObject({ ok: true, data: { dryRun: true, result: { task: { title: 'Preview' } }, warnings: [] } });
    const invalid = await app.request(API_PATHS.tasks, { ...request, headers: { ...request.headers, 'Taskoid-Source': 'invalid' } });
    expect(invalid.status).toBe(400);
    expect(apply).not.toHaveBeenCalled();
    apply.mockResolvedValue({ ok: false, error: { code: 'idempotency_key_reused', message: 'Reused' } });
    expect((await app.request(API_PATHS.tasks, request)).status).toBe(422);
  });

  it('validates audit cursors and returns the default empty page', async () => {
    const app = buildApp(asStaff());
    const headers = { [TENANT_HEADER]: 'acme' };
    expect(await (await app.request(API_PATHS.audit, { headers })).json()).toEqual({ ok: true, data: { items: [], nextCursor: null } });
    for (const query of ['?cursor=invalid', '?limit=0', '?cursor=seq_zzzzzzzzzzzzzzzzzzzzzzzzzz']) {
      expect((await app.request(API_PATHS.audit + query, { headers })).status).toBe(400);
    }
    const deps = asStaff();
    deps.tenantAccess.findStaffGrant = async () => null;
    deps.tenantAccess.findMember = async () => ({ id: 'member', tenantId: acme.id, userId: user.userId, email: user.email, displayName: null, tags: [], marketingConsents: [], externalCustomerIds: [], createdAt: '2026-07-15T00:00:00.000Z', lastSeenAt: null });
    const denied = await buildApp(deps).request(API_PATHS.audit, { headers });
    expect(denied.status).toBe(403);
  });

  it('creates and lists tasks through the registered tenant routes', async () => {
    const deps = asStaff();
    deps.ids = { nextId: () => '018f1234-5678-7000-8000-000000000001' };
    const rows: Task[] = [];
    deps.catalog.apply = async (plan) => { for (const row of plan.rows) if (row.kind === 'task') rows.push(row.value); return { ok: true, value: { response: plan.response, replayed: false } }; };
    const pages: PageRequest[] = [];
    deps.tasks = {
      relations: async () => [],
      find: async () => null,
      listPageByTenant: async (tenantId, page) => {
        pages.push(page);
        return { items: rows.filter((task) => task.tenantId === tenantId), next: null };
      },
      quickAddDirectory: async () => ({ projects: [], sections: [], labels: [], actors: [] }),
    };
    const app = buildApp(deps);
    const created = await app.request(API_PATHS.tasks, {
      method: 'POST',
      headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
      body: JSON.stringify({ title: '  First task  ' }),
    });
    expect(created.status).toBe(200);
    expect(rows[0]?.id).toBe('018f1234-5678-7000-8000-000000000001');
    expect(await created.json()).toMatchObject({ ok: true, data: { task: {
      id: 'tsk_01hw938nkre008000000000001', title: 'First task',
      createdAt: '2026-07-15T00:00:00.000Z',
    } } });
    const listed = await app.request(API_PATHS.tasks, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ ok: true, data: { items: rows.map((task) => ({ ...taskListItem(task), openBlockerCount: 0, openBlockerRef: null })), nextCursor: null } });
    expect(listed.headers.get('cache-control')).toBe('no-store');
    expect(pages).toEqual([{ after: null, limit: PAGE_LIMIT_DEFAULT }]);
  });

  it('serves /api/v1/tasks with a cursor that round-trips the next key', async () => {
    const deps = asStaff();
    const key = { createdAt: '2026-07-15T00:00:00.000Z', id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01' };
    const pages: PageRequest[] = [];
    deps.tasks = {
      relations: async () => [],
      find: async () => null,
      listPageByTenant: async (_tenantId, page) => {
        pages.push(page);
        return { items: [], next: page.after === null ? key : null };
      },
      quickAddDirectory: async () => ({ projects: [], sections: [], labels: [], actors: [] }),
    };
    const app = buildApp(deps);
    expect(API_PATHS.tasks).toBe('/api/v1/tasks');
    const first = await app.request(`${API_PATHS.tasks}?limit=1`, { headers: { [TENANT_HEADER]: 'acme' } });
    const firstBody = envelopeSchema(tasksListOutputSchema).parse(await first.json());
    const nextCursor = firstBody.ok ? firstBody.data.nextCursor : null;
    expect(nextCursor).toEqual(expect.any(String));
    expect(nextCursor).not.toContain(key.id);
    const second = await app.request(`${API_PATHS.tasks}?limit=1&cursor=${nextCursor ?? ''}`, {
      headers: { [TENANT_HEADER]: 'acme' },
    });
    expect(await second.json()).toEqual({ ok: true, data: { items: [], nextCursor: null } });
    expect(pages).toEqual([{ after: null, limit: 1 }, { after: key, limit: 1 }]);
  });

  it.each(['limit=0', 'limit=201', 'limit=two', 'cursor=not-a-cursor'])('rejects the task page query %s', async (query) => {
    const response = await buildApp(asStaff()).request(`${API_PATHS.tasks}?${query}`, {
      headers: { [TENANT_HEADER]: 'acme' },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, code: 'validation' });
  });

  it.each(['not-json', JSON.stringify({ title: '' })])('rejects invalid task payloads', async (body) => {
    const response = await buildApp(asStaff()).request(API_PATHS.tasks, {
      method: 'POST', headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' }, body,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, code: 'validation' });
  });

  it.each(['GET', 'POST'])('denies tenant-less task %s requests', async (method) => {
    const deps = baseDeps();
    deps.authPort = { getAuthenticatedUser: async () => user };
    const response = await buildApp(deps).request(API_PATHS.tasks, {
      method,
      ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Denied' }) } : {}),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ ok: false, code: 'forbidden' });
  });

  it('serves the members list to resolved staff (member:read)', async () => {
    const deps = asStaff();
    deps.members = {
      ...deps.members,
      listByTenant: async () => [
        {
          id: 'm-1',
          tenantId: 't-acme',
          userId: null,
          email: 'alice@example.com',
          displayName: 'Alice',
          tags: [],
          marketingConsents: [],
          externalCustomerIds: [],
          createdAt: '2026-07-10T00:00:00.000Z',
          lastSeenAt: null,
        },
      ],
    };
    const res = await buildApp(deps).request(API_PATHS.members, {
      headers: { [TENANT_HEADER]: 'acme' },
    });

    expect(res.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(true);
    if (body.ok) expect(memberListOutputSchema.parse(body.data).members).toHaveLength(1);
  });

  it('forbids an end-customer member from reading the roster (staff-only capability)', async () => {
    const deps = baseDeps();
    deps.authPort = { getAuthenticatedUser: async () => user };
    deps.tenants = { ...deps.tenants, findBySlug: async () => acme };
    deps.tenantAccess = {
      ...deps.tenantAccess,
      findMember: async () => ({
        id: 'm-1',
        tenantId: 't-acme',
        userId: 'user-1',
        email: 'demo@taskoid.test',
        displayName: null,
        tags: [],
        marketingConsents: [],
        externalCustomerIds: [],
        createdAt: '2026-07-10T00:00:00.000Z',
        lastSeenAt: null,
      }),
    };
    const res = await buildApp(deps).request(API_PATHS.members, {
      headers: { [TENANT_HEADER]: 'acme' },
    });

    expect(res.status).toBe(403);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(false);
    if (!body.ok) expect(body.code).toBe('forbidden');
  });

  const asAdmin = (): AppDeps => {
    const deps = asStaff();
    deps.tenantAccess = {
      ...deps.tenantAccess,
      findStaffGrant: async () => ({ tenant: acme, staffRole: 'admin' }),
    };
    return deps;
  };

  it('lets an owner grant admin access to an existing account (FR-8)', async () => {
    const deps = asStaff();
    deps.users = { findByEmail: async () => ({ userId: 'u-new', email: 'carlos@example.com', name: 'Carlos' }) };
    const res = await buildApp(deps).request(API_PATHS.staff, {
      method: 'POST',
      headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'carlos@example.com' }),
    });

    expect(res.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await res.json());
    expect(body.ok).toBe(true);
    if (body.ok) {
      const parsed = staffGrantOutputSchema.parse(body.data);
      expect(parsed).toMatchObject({ granted: true, staff: { role: 'admin', email: 'carlos@example.com' } });
    }
  });

  it('returns not_found when granting to an email with no account (no invitations)', async () => {
    const deps = asStaff();
    deps.users = { findByEmail: async () => null };
    const res = await buildApp(deps).request(API_PATHS.staff, {
      method: 'POST',
      headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ghost@example.com' }),
    });

    expect(res.status).toBe(404);
    const body = looseEnvelopeSchema.parse(await res.json());
    if (!body.ok) expect(body.code).toBe('not_found');
  });

  it('forbids an admin from granting staff access (owner-only)', async () => {
    const deps = asAdmin();
    deps.users = { findByEmail: async () => ({ userId: 'u-new', email: 'carlos@example.com', name: 'Carlos' }) };
    const res = await buildApp(deps).request(API_PATHS.staff, {
      method: 'POST',
      headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'carlos@example.com' }),
    });

    expect(res.status).toBe(403);
    const body = looseEnvelopeSchema.parse(await res.json());
    if (!body.ok) expect(body.code).toBe('forbidden');
  });

  it('serves the staff roster to a resolved admin (staff:read is shared)', async () => {
    const deps = asAdmin();
    deps.staff = {
      ...deps.staff,
      listByTenant: async () => [
        { id: 'g-1', userId: 'user-1', email: 'demo@taskoid.test', name: 'Demo', role: 'owner' },
      ],
    };
    const res = await buildApp(deps).request(API_PATHS.staff, {
      headers: { [TENANT_HEADER]: 'acme' },
    });

    expect(res.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await res.json());
    if (body.ok) expect(staffListOutputSchema.parse(body.data).staff).toHaveLength(1);
  });

  it('blocks revoking the last owner with a validation envelope (lockout guard)', async () => {
    const deps = asStaff();
    deps.staff = {
      ...deps.staff,
      findGrant: async () => ({ id: 'g-owner', userId: 'user-1', role: 'owner' }),
      revokeLastOwnerSafe: async () => 0,
    };
    const res = await buildApp(deps).request(API_PATHS.staffRevoke, {
      method: 'POST',
      headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'user-1' }),
    });

    expect(res.status).toBe(400);
    const body = looseEnvelopeSchema.parse(await res.json());
    if (!body.ok) expect(body.code).toBe('validation');
  });
});


describe('request correlation across body limiting', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

  beforeAll(() => provider.register());
  afterEach(() => exporter.reset());
  afterAll(async () => provider.shutdown());

  it.each([
    { name: 'no Content-Length', headers: {}, body: '{}', status: 401 },
    { name: 'chunked body', headers: { 'transfer-encoding': 'chunked' }, body: '{}', status: 401 },
    { name: 'known Content-Length', headers: { 'content-length': '2' }, body: '{}', status: 401 },
    { name: 'oversized stream', headers: {}, body: 'x'.repeat(102401), status: 413 },
  ])('keeps the problem, header and span correlated for $name', async ({ headers, body, status }) => {
    const response = await buildApp(baseDeps()).request(API_PATHS.cards, { method: 'POST', headers, body });
    expect(response.status).toBe(status);
    const problem = problemSchema.parse(await response.json());
    expect(problem.requestId).toBe(response.headers.get('x-request-id'));
    await provider.forceFlush();
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes['app.request.id']).toBe(problem.requestId);
  });

  it('correlates a thrown dependency after body replacement with Sentry and the span', async () => {
    const failure = new Error('authentication dependency failed');
    const capture = vi.spyOn(observability, 'captureServerException');
    const deps = baseDeps();
    deps.authPort = { getAuthenticatedUser: async () => { throw failure; } };
    const response = await buildApp(deps).request(API_PATHS.cards, { method: 'POST', body: '{}' });
    expect(response.status).toBe(500);
    const problem = problemSchema.parse(await response.json());
    expect(problem.requestId).toBe(response.headers.get('x-request-id'));
    expect(capture).toHaveBeenCalledExactlyOnceWith(failure, {
      appError: { code: 'internal', message: problem.detail }, identity: undefined, requestId: problem.requestId,
    });
    await provider.forceFlush();
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes['app.request.id']).toBe(problem.requestId);
  });
});

describe('registry-wide RFC 9457 errors', () => {
  it.each(Object.entries({ ...API_ROUTES, ...PUBLIC_API_ROUTES }))('%s exposes only problem+json on its error path', async (name, route) => {
    const deps = baseDeps();
    deps.health = { ...deps.health, pingDatabase: async () => { throw new Error('dependency failed'); } };
    const path = route.path.replace(':slug', 'INVALID').replace(':version', 'invalid');
    const method = name === 'healthLive' || name === 'config' || name === 'openapi' ? 'POST' : route.method;
    const response = await buildApp(deps).request(path, {
      method,
      ...(method === 'GET' ? {} : { headers: { 'content-type': 'application/json' }, body: '{}' }),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const problem = problemSchema.parse(await response.json());
    expect(problem.status).toBe(response.status);
    expect(problem.requestId).toBe(response.headers.get('x-request-id'));
    expect(problem.instance).toBe(path);
  });

  it('keeps distinct request ids across concurrent malformed and oversized requests', async () => {
    const deps = baseDeps();
    deps.authPort = { getAuthenticatedUser: async () => user };
    const app = buildApp(deps);
    const responses = await Promise.all(['{', 'x'.repeat(102401), '{'].map((body) => app.request(API_PATHS.tenants, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    })));
    const ids = [];
    for (const response of responses) {
      const problem = problemSchema.parse(await response.json());
      expect(problem.requestId).toBe(response.headers.get('x-request-id'));
      ids.push(problem.requestId);
    }
    expect(new Set(ids).size).toBe(responses.length);
  });
});

it('cookie CSRF checks use the configured public scheme and target host before authentication', async () => {
  const deps = baseDeps();
  deps.publicProtocol = 'https:';
  const authenticate = vi.spyOn(deps.authPort, 'getAuthenticatedUser');
  const app = buildApp(deps);
  for (const origin of [undefined, 'null', 'https://sibling.example.test', 'http://tenant.example.test']) {
    const response = await app.request('http://tenant.example.test/api/v1/projects/invalid/archive', { method: 'POST', headers: { cookie: 'session=opaque', ...(origin ? { origin } : {}) } });
    expect(response.status).toBe(403);
  }
  expect(authenticate).not.toHaveBeenCalled();
  const allowed = await app.request('http://tenant.example.test/api/v1/projects/invalid/archive', { method: 'POST', headers: { cookie: 'session=opaque', origin: 'https://tenant.example.test' } });
  expect(allowed.status).toBe(401);
  expect(authenticate).toHaveBeenCalledOnce();
});
