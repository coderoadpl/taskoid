import { registerCommentRoutes } from './comment-routes.js';
import { registerLabelRoutes } from './label-routes.js';
import { registerEpicRoutes } from './epic-routes.js';
import { registerPortfolioRoute } from './portfolio-route.js';
import { registerOverviewRoute } from './overview-route.js';
import { registerAgentFeedRoute } from './agent-feed-route.js';
import { registerTaskRelationRoutes } from './task-relation-routes.js';
import { registerProjectRoutes } from './project-routes.js';
import { registerLiveRoutes } from './live-routes.js';
import { registerWorkLogRoutes } from './work-log-routes.js';
import { registerApiTokenRoutes } from './api-token-routes.js';
import { apiTokenRouteGate, apiTokenScopeGate } from './api-token-auth.js';
import { secretMatches } from './secret-match.js';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';

import {
  writeHeadersSchema,
  API_PATHS,
  auditQuerySchema, auditToWire, decodeAuditCursor, encodeAuditCursor, PAGE_LIMIT_DEFAULT,
  TENANT_HEADER,
  cardCreateInputSchema,
  cardMoveInputSchema,
  cardsListQuerySchema,
  memberEnsureInputSchema,
  memberExportQuerySchema,
  memberRemoveInputSchema,
  memberUpdateInputSchema,
  staffGrantInputSchema,
  staffRevokeInputSchema,
  tenantCreateInputSchema,
  todoCreateInputSchema,
} from '@taskoid/contract';
import {
  appError,
  domainAddInputSchema,
  domainCheckInputSchema,
  domainRemoveInputSchema,
  err,
  forbidden,
  internal,
  notFound,
  ok,
  unauthorized,
  unavailable,
  validation,
  type Identity,
} from '@taskoid/domain';
import {
  addCard,
  addDomain,
  addTodo,
  getTask,
  addTask,
  writeTask,
  trashTask,
  bulkTasks,
  quickAddTask,
  listTrash,
  revertAudit,
  listTasks,
  listAudit,
  checkDomain,
  createTenant,
  ensureMember,
  exportMember,
  grantAdmin,
  listCards,
  listDomains,
  listMembers,
  listMyTenants,
  listStaff,
  listTodos,
  moveCard,
  removeDomain,
  removeMember,
  resolveIdentity,
  revokeAdmin,
  runBackfillBatch,
  tenantCreationContext,
  updateMember,
  type Ctx,
} from '#core/index.js';
import { BETTER_AUTH_API_PATH_PATTERN } from '#adapters/auth/create-auth.js';

import type { AppDeps } from './composition.js';
import { parseLimit } from './internal-app.js';
import { reportUnhandledException } from './exception-reporting.js';
import { registerDiscoveryRoutes, registerPublicRoutes } from './public-app.js';
import { requestContext, requestIdMiddleware, respond, storedResponse } from './respond.js';
import { telemetryMiddleware } from './telemetry.js';
import { getWorkspace, getCurrentMe, updateWorkspace } from '#core/index.js';
import { workspaceUpdateSchema } from '@taskoid/domain';
import { parseWriteRequest, readJsonBody } from './write-request.js';
import { APP_VERSION } from './version.js';
import { tailscaleAuthorization } from './tailscale-owner.js';
import { registerMcpRoute } from './mcp.js';
import { audienceAccepted } from './oauth-audience.js';
import { apiBearerChallenge, registerOAuthRoutes } from './oauth-routes.js';
import { registerOAuthGrantRoutes } from './oauth-grant-routes.js';

type Vars = { Variables: { identity: Identity; sessionId: string | null } };

// The Better Auth namespace prefix, derived from the one sanctioned pattern so no
// route string is spelled by hand (lint bans literal auth routes outside adapters).
const BETTER_AUTH_PATH_PREFIX = BETTER_AUTH_API_PATH_PATTERN.slice(0, -1);

export const buildApp = (deps: AppDeps) => {
  const app = new Hono<Vars>();
  const { auth, tailscaleOwner } = deps;

  const ctxOf = (identity: Identity): Ctx => ({
    identity,
    tenantCreationMode: deps.tenantCreationMode,
  });

  // Security baseline (architecture §Security baseline). style-src allows
  // inline because emotion injects runtime <style> tags; scripts stay 'self'.
  // On Vercel the static SPA bypasses this function — vercel.json carries the
  // same headers for non-/api/ paths; this middleware covers API + self-host.
  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
      },
      referrerPolicy: 'strict-origin-when-cross-origin',
    }),
  );
  app.use('*', telemetryMiddleware);
  app.use('*', requestIdMiddleware);
  if (tailscaleOwner) app.use('*', tailscaleAuthorization(tailscaleOwner));

  // JSON payloads are small; a 100KB cap is a cheap DoS floor under Vercel's
  // 4.5MB platform backstop. The over-limit response stays an envelope so
  // clients never see a non-JSON body from the API.
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: 100 * 1024,
      onError: (c) => respond(c.req, err(appError('payload_too_large', 'Request body exceeds the 100KB limit'))),
    }),
  );
  app.use('/api/*', apiBearerChallenge(deps));

  // The one server error seam: an unhandled throw (an infra rejection a
  // use-case never catches) is normalized to `internal` exactly here. Both
  // observers attach to that single error — the OTel span and the Sentry sink —
  // so there is one capture path, never scattered `captureException` calls.
  app.onError((error, c) => {
    const appError = internal();
    reportUnhandledException(error, { appError, identity: c.get('identity'), requestId: requestContext(c.req).requestId });
    return respond(c.req, err(appError));
  });

  // Health surface (public, before tenant resolution): liveness never touches
  // the database; readiness gates on it (503 when down); the compat `/api/health`
  // reports the database inline at 200. All three carry the deploy attestation.
  const attestation = { version: APP_VERSION, sha: deps.commitSha };

  app.get(API_PATHS.healthLive, (c) => respond(c.req, ok({ status: 'ok' as const, ...attestation })));

  const sampleHealth = async () => {
    if (deps.health.sample !== undefined) return deps.health.sample();
    return await deps.health.pingDatabase()
      ? { database: 'up' as const, migrations: await deps.health.migrationStatus() }
      : { database: 'down' as const };
  };

  app.get(API_PATHS.healthReady, async (c) => {
    const sample = await sampleHealth();
    if (sample.database === 'down') return respond(c.req, err(unavailable('Database is not reachable')));
    const { migrations } = sample;
    return respond(c.req, migrations.state === 'pending'
      ? err(appError('unavailable', `Database schema is behind: ${String(migrations.applied)} of ${String(migrations.expected)} migrations applied`, { migrations }))
      : ok({ status: 'ok' as const, ...attestation, database: 'up' as const, migrations }));
  });

  app.get(API_PATHS.health, async (c) => {
    const sample = await sampleHealth();
    return respond(c.req, ok({
      status: 'ok' as const,
      ...attestation,
      ...sample,
    }));
  });

  registerMcpRoute(app, deps);

  if (!tailscaleOwner) app.use('/api/*', apiTokenRouteGate());

  if (auth && !tailscaleOwner) app.on(['GET', 'POST'], BETTER_AUTH_API_PATH_PATTERN, (c) => auth.handler(c.req.raw));

  // Unauthenticated client config (which optional auth methods are wired), read
  // by the pre-auth login/register pages. Flags only, never a secret. Mounted
  // above the `/api/*` tenant middleware so it answers without a session.
  app.get(API_PATHS.config, (c) => respond(c.req, ok({ googleEnabled: deps.googleEnabled, emailEnabled: deps.email !== null, signIn: deps.signIn })));

  // C4 backfill batch endpoint for the Vercel target (§Backfills). Vercel has no
  // private INTERNAL_PORT, so the same executor runs on the public app behind a
  // strong shared-secret header. Mounted ONLY when the secret is configured, so a
  // deploy without one cannot expose it; self-host runs the identical executor on
  // the network-isolated internal app instead. Tradeoff: the self-host surface is
  // unreachable by construction (private network), while the Vercel surface is
  // reachable but authenticated — a cron carries the secret, an attacker does not.
  // Placed above the `/api/*` tenant middleware: it is a system op, not tenant-scoped.
  if (!tailscaleOwner && deps.backfillSecret) {
    const secret = deps.backfillSecret;
    app.post('/api/internal/backfills/:name', async (c) => {
      if (!secretMatches(c.req.header('x-internal-secret'), secret)) return respond(c.req, err(unauthorized()));
      const result = await runBackfillBatch(c.req.param('name'), parseLimit(c.req.query('limit')), {
        backfills: deps.backfills,
      });
      return respond(c.req, result.ok ? ok(result.value) : result);
    });
  }

  registerDiscoveryRoutes(app);
  if (!tailscaleOwner) registerPublicRoutes(app, deps);
  registerOAuthRoutes(app, deps);

  if (!tailscaleOwner) app.use('/api/*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('cookie')) {
      const target = new URL(c.req.url);
      target.protocol = deps.publicProtocol;
      if (c.req.header('origin') !== target.origin) return respond(c.req, err(appError('forbidden', 'Cookie-authenticated writes require the target Origin')));
    }
    await next();
  });

  registerOAuthGrantRoutes(app, deps);

  // Tenant listing and creation sit ABOVE tenant resolution: they are not scoped
  // by the tenant the current host resolves to (§Authorization). Serving them
  // here lets the switcher and post-register onboarding work on ANY host,
  // including a tenant domain the caller has no access to (where the `/api/*`
  // middleware below would 403).
  if (!tailscaleOwner) app.get(API_PATHS.tenants, async (c) => {
    const user = await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
    if (!user) return respond(c.req, err(unauthorized()));
    if (user.apiToken) return respond(c.req, err(forbidden('This route does not accept API tokens')));
    const ctx = await tenantCreationContext(user, deps.tenantCreationMode, deps);
    const result = await listMyTenants(ctx, deps);
    return respond(c.req, result.ok ? ok(result.value) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.tenants, async (c) => {
    const user = await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
    if (!user) return respond(c.req, err(unauthorized()));
    if (user.apiToken) return respond(c.req, err(forbidden('This route does not accept API tokens')));
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = tenantCreateInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid tenant payload', parsed.error.flatten())));
    }
    const ctx = await tenantCreationContext(user, deps.tenantCreationMode, deps);
    const writeHeaders = writeHeadersSchema.safeParse({ 'Taskoid-Source': c.req.header('Taskoid-Source'), 'Taskoid-Host': c.req.header('Taskoid-Host') });
    if (!writeHeaders.success) return respond(c.req, err(validation('Invalid write metadata')));
    const result = await createTenant(ctx, parsed.data, deps, { requestId: requestContext(c.req).requestId, sessionId: user.sessionId ?? null,
      source: writeHeaders.data['Taskoid-Source'] ?? 'api', host: writeHeaders.data['Taskoid-Host'] ?? null });
    return respond(c.req, result.ok ? ok({ tenant: result.value }) : result);
  });

  // Everything below is tenant-aware: authenticate, resolve tenant, inject identity.
  if (!tailscaleOwner) app.use('/api/*', async (c, next) => {
    const dryRun = c.req.method !== 'GET' && c.req.method !== 'HEAD' && (c.req.queries('dryRun')?.includes('true') ?? false);
    const user = await deps.authPort.getAuthenticatedUser(c.req.raw.headers, { dryRun });
    if (user?.apiToken !== undefined && !audienceAccepted(c.req.raw, user.apiToken.audience)) return respond(c.req, err(unauthorized()));
    const identity = await resolveIdentity(
      user,
      {
        host: c.req.header('host') ?? '',
        tenantHeader: c.req.header(TENANT_HEADER) ?? null,
        dryRun,
      },
      deps,
    );
    if (!identity.ok) return respond(c.req, identity);
    c.set('identity', identity.value);
    c.set('sessionId', user?.sessionId ?? null);
    await next();
  });

  if (!tailscaleOwner) app.use('/api/*', apiTokenScopeGate());
  if (!tailscaleOwner) registerApiTokenRoutes(app, deps);

  registerProjectRoutes(app, deps);
  registerLabelRoutes(app, deps);
  registerEpicRoutes(app, deps);
  registerPortfolioRoute(app, deps);
  registerOverviewRoute(app, deps);
  registerAgentFeedRoute(app, deps);
  registerTaskRelationRoutes(app, deps);
  registerCommentRoutes(app, deps);
  registerWorkLogRoutes(app, deps);
  registerLiveRoutes(app, deps);

  app.get(API_PATHS.currentMe, async (c) => respond(c.req, await getCurrentMe(ctxOf(c.get('identity')), deps)));
  app.get(API_PATHS.workspace, async (c) => respond(c.req, await getWorkspace(ctxOf(c.get('identity')), deps)));
  app.patch(API_PATHS.workspace, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = workspaceUpdateSchema.safeParse(body);
    if (!parsed.success) return respond(c.req, err(validation('Invalid workspace settings', {
      ...parsed.error.flatten(), unknownFields: parsed.error.issues.flatMap((issue) => issue.code === 'unrecognized_keys' ? issue.keys : []),
    })));
    const request = parseWriteRequest(c.req.raw, body, { userId: c.get('identity').userId, sessionId: c.get('sessionId'), actorId: c.get('identity').actor?.id ?? null, apiTokenId: c.get('identity').apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await updateWorkspace(ctxOf(c.get('identity')), parsed.data, deps, request.value, (data) => storedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    const { response, replayed } = result.value;
    return new Response(response.body, { status: response.status, headers: {
      ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });

  app.get(API_PATHS.me, (c) => {
    const identity = c.get('identity');
    return respond(c.req,
      ok({
        userId: identity.userId,
        email: identity.email,
        name: identity.name,
        emailVerified: identity.emailVerified,
        tenant:
          identity.tenantId &&
          identity.tenantSlug &&
          identity.tenantName &&
          (identity.staffRole || identity.memberId)
            ? {
                id: identity.tenantId,
                slug: identity.tenantSlug,
                name: identity.tenantName,
                staffRole: identity.staffRole,
                memberId: identity.memberId,
              }
            : null,
      }),
    );
  });

  app.get(API_PATHS.todos, async (c) => {
    const result = await listTodos(ctxOf(c.get('identity')), deps);
    return respond(c.req, result.ok ? ok({ todos: result.value }) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.todos, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = todoCreateInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid todo payload', parsed.error.flatten())));
    }
    const result = await addTodo(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok({ todo: result.value }) : result);
  });

  app.get(API_PATHS.audit, async (c) => {
    const query = auditQuerySchema.safeParse(c.req.query());
    if (!query.success) return respond(c.req, err(validation('Invalid audit query')));
    const limit = query.data.limit ?? PAGE_LIMIT_DEFAULT;
    const after = decodeAuditCursor(query.data.cursor);
    if (BigInt(after) > 9223372036854775807n) return respond(c.req, err(validation('Invalid audit cursor')));
    const result = await listAudit(ctxOf(c.get('identity')), after, limit + 1, deps);
    if (!result.ok) return respond(c.req, result);
    const items = result.value.slice(0, limit);
    const last = items.at(-1);
    return respond(c.req, ok({ items: items.map(auditToWire), nextCursor: result.value.length > limit && last ? encodeAuditCursor(last.seq) : null }));
  });

  app.get(API_PATHS.tasks, async (c) => respond(c.req, await listTasks(ctxOf(c.get('identity')), c.req.query(), deps)));
  app.get(API_PATHS.taskGet, async (c) => {
    const result = await getTask(ctxOf(c.get('identity')), c.req.param('id'), deps);
    const response = respond(c.req, result);
    if (result.ok) response.headers.set('ETag', '"' + result.value.task.version + '"');
    return response;
  });
  for (const [path, operation] of [[API_PATHS.taskUpdate, 'update'], [API_PATHS.taskComplete, 'complete'], [API_PATHS.taskCancel, 'cancel'], [API_PATHS.taskReopen, 'reopen']] as const) {
    app.on(operation === 'update' ? 'PATCH' : 'POST', path, async (c) => {
      const body: unknown = await c.req.json().catch(() => null);
      const request = parseWriteRequest(c.req.raw, body, { userId: c.get('identity').userId, sessionId: c.get('sessionId'), actorId: c.get('identity').actor?.id ?? null, apiTokenId: c.get('identity').apiTokenId }, requestContext(c.req).requestId);
      if (!request.ok) return respond(c.req, request);
      const result = await writeTask(ctxOf(c.get('identity')), operation, c.req.param('id'), body, deps, request.value, (data) => {
        const response = storedResponse(c.req, ok(data));
        response.headers['ETag'] = '"' + data.task.version + '"';
        return response;
      });
      if (!result.ok) return respond(c.req, result);
      if ('dryRun' in result.value) return respond(c.req, ok(result.value));
      const { response, replayed } = result.value;
      return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
    });
  }

  for (const [path, operation] of [[API_PATHS.taskDelete, 'delete'], [API_PATHS.taskRestore, 'restore']] as const) {
    app.on(operation === 'delete' ? 'DELETE' : 'POST', path, async (c) => {
      const json = await readJsonBody(c.req);
      if (!json.ok) return respond(c.req, json);
      const body = json.value;
      const request = parseWriteRequest(c.req.raw, body, { userId: c.get('identity').userId, sessionId: c.get('sessionId'), actorId: c.get('identity').actor?.id ?? null, apiTokenId: c.get('identity').apiTokenId }, requestContext(c.req).requestId);
      if (!request.ok) return respond(c.req, request);
      const result = await trashTask(ctxOf(c.get('identity')), operation, c.req.param('id'), body, deps, request.value, (data) => {
        const response = storedResponse(c.req, ok(data));
        response.headers['ETag'] = '"' + data.task.version + '"';
        return response;
      });
      if (!result.ok) return respond(c.req, result);
      if ('dryRun' in result.value) return respond(c.req, ok(result.value));
      const { response, replayed } = result.value;
      return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
    });
  }
  app.post(API_PATHS.tasksBulk, async (c) => {
    const json = await readJsonBody(c.req);
    if (!json.ok) return respond(c.req, json);
    const body = json.value;
    const request = parseWriteRequest(c.req.raw, body, { userId: c.get('identity').userId, sessionId: c.get('sessionId'), actorId: c.get('identity').actor?.id ?? null, apiTokenId: c.get('identity').apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await bulkTasks(ctxOf(c.get('identity')), body, deps, request.value, (data) => storedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    const { response, replayed } = result.value;
    return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
  });
  app.post(API_PATHS.tasksQuick, async (c) => {
    const json = await readJsonBody(c.req);
    if (!json.ok) return respond(c.req, json);
    const request = parseWriteRequest(c.req.raw, json.value, { userId: c.get('identity').userId, sessionId: c.get('sessionId'), actorId: c.get('identity').actor?.id ?? null, apiTokenId: c.get('identity').apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await quickAddTask(ctxOf(c.get('identity')), json.value, deps, request.value, (data) => storedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('preview' in result.value) return respond(c.req, ok(result.value.preview));
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    const { response, replayed } = result.value;
    return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
  });
  app.get(API_PATHS.trash, async (c) => respond(c.req, await listTrash(ctxOf(c.get('identity')), c.req.query(), deps)));
  app.post(API_PATHS.auditRevert, async (c) => {
    const json = await readJsonBody(c.req);
    if (!json.ok) return respond(c.req, json);
    const body = json.value;
    const request = parseWriteRequest(c.req.raw, body, { userId: c.get('identity').userId, sessionId: c.get('sessionId'), actorId: c.get('identity').actor?.id ?? null, apiTokenId: c.get('identity').apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await revertAudit(ctxOf(c.get('identity')), c.req.param('id'), body, deps, request.value, (data) => storedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    const { response, replayed } = result.value;
    return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
  });

  app.post(API_PATHS.tasks, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const request = parseWriteRequest(c.req.raw, body, { userId: c.get('identity').userId, sessionId: c.get('sessionId'), actorId: c.get('identity').actor?.id ?? null, apiTokenId: c.get('identity').apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await addTask(ctxOf(c.get('identity')), body, deps, request.value, (data) => {
      const response = storedResponse(c.req, ok(data));
      response.headers['ETag'] = '"' + data.task.version + '"';
      return response;
    });
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    const { response, replayed } = result.value;
    return new Response(response.body, { status: response.status, headers: {
      ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });

  app.get(API_PATHS.cards, async (c) => {
    const parsed = cardsListQuerySchema.safeParse({ board: c.req.query('board') });
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid board', parsed.error.flatten())));
    }
    const result = await listCards(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok({ cards: result.value }) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.cards, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = cardCreateInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid card payload', parsed.error.flatten())));
    }
    const result = await addCard(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok({ card: result.value }) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.cardsMove, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = cardMoveInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid card move payload', parsed.error.flatten())));
    }
    const result = await moveCard(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok({ card: result.value }) : result);
  });

  app.get(API_PATHS.members, async (c) => {
    const result = await listMembers(ctxOf(c.get('identity')), deps);
    return respond(c.req, result.ok ? ok({ members: result.value }) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.members, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = memberEnsureInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid member payload', parsed.error.flatten())));
    }
    const result = await ensureMember(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok(result.value) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.membersUpdate, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = memberUpdateInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid member update payload', parsed.error.flatten())));
    }
    const result = await updateMember(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok({ member: result.value }) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.membersRemove, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = memberRemoveInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid member reference', parsed.error.flatten())));
    }
    const result = await removeMember(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok(result.value) : result);
  });

  app.get(API_PATHS.membersExport, async (c) => {
    const parsed = memberExportQuerySchema.safeParse({ id: c.req.query('id') });
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid member reference', parsed.error.flatten())));
    }
    const result = await exportMember(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok(result.value) : result);
  });

  app.get(API_PATHS.staff, async (c) => {
    const result = await listStaff(ctxOf(c.get('identity')), deps);
    return respond(c.req, result.ok ? ok({ staff: result.value }) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.staff, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = staffGrantInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid admin grant payload', parsed.error.flatten())));
    }
    const result = await grantAdmin(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok(result.value) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.staffRevoke, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = staffRevokeInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid staff reference', parsed.error.flatten())));
    }
    const result = await revokeAdmin(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok(result.value) : result);
  });

  app.get(API_PATHS.domains, async (c) => {
    const result = await listDomains(ctxOf(c.get('identity')), deps);
    return respond(c.req, result.ok ? ok({ domains: result.value, target: deps.domainTarget }) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.domains, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = domainAddInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid domain payload', parsed.error.flatten())));
    }
    const result = await addDomain(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok(result.value) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.domainsCheck, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = domainCheckInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid domain payload', parsed.error.flatten())));
    }
    const result = await checkDomain(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok(result.value) : result);
  });

  if (!tailscaleOwner) app.post(API_PATHS.domainsRemove, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = domainRemoveInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(c.req, err(validation('Invalid domain payload', parsed.error.flatten())));
    }
    const result = await removeDomain(ctxOf(c.get('identity')), parsed.data, deps);
    return respond(c.req, result.ok ? ok(result.value) : result);
  });

  // Total the API surface: any /api/* request that reached here matched no route
  // above — an unknown path or a wrong method on a known path. Return the taxonomy
  // `not_found` envelope through `respond` (so it inherits no-store + is folded
  // into the request span) instead of Hono's bare 404 text/plain, which the client
  // can only degrade to a generic `internal` "Non-JSON response". The Better Auth
  // namespace is carved out: it owns that prefix for every method, so defer to its
  // handler rather than masking a real auth route with our envelope.
  app.all('/api/*', (c) =>
    auth && !tailscaleOwner && c.req.path.startsWith(BETTER_AUTH_PATH_PREFIX)
      ? auth.handler(c.req.raw)
      : respond(c.req, err(notFound(`No API route for ${c.req.method} ${new URL(c.req.url).pathname}`))),
  );

  app.notFound((c) => respond(c.req, err(notFound())));

  return app;
};
