import type { Hono } from 'hono';
import { API_PATHS } from '@taskoid/contract';
import { err, ok, validation, type Identity } from '@taskoid/domain';
import { readRelations, writeTaskRelation } from '#core/index.js';
import type { AppDeps } from './composition.js';
import { parseWriteRequest } from './write-request.js';
import { requestContext, respond, storedResponse } from './respond.js';

type RelationApp = Hono<{ Variables: { identity: Identity; sessionId: string | null } }>;
export const registerTaskRelationRoutes = (app: RelationApp, deps: AppDeps) => {
  const ctx = (identity: Identity) => ({ identity, tenantCreationMode: deps.tenantCreationMode });
  app.get(API_PATHS.taskRelations, async (c) => respond(c.req, await readRelations(ctx(c.get('identity')), c.req.param('id'), deps)));
  for (const [method, path] of [['POST', API_PATHS.taskRelationCreate], ['DELETE', API_PATHS.taskRelationDelete]] as const) {
    app.on(method, path, async (c) => {
      const text = await c.req.text();
      let body: unknown = {};
      try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
      const identity = c.get('identity');
      const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
      if (!request.ok) return respond(c.req, request);
      const result = await writeTaskRelation(ctx(identity), c.req.param('id') ?? '', method === 'DELETE' ? c.req.param('relationId') ?? '' : null,
        body, deps, request.value, (data) => storedResponse(c.req, ok(data)));
      if (!result.ok) return respond(c.req, result);
      if ('dryRun' in result.value) return respond(c.req, ok(result.value));
      const { response, replayed } = result.value;
      return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
    });
  }
};
