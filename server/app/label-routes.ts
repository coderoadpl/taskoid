import type { Hono } from 'hono';
import { API_PATHS } from '@taskoid/contract';
import { ok, err, validation, type Identity } from '@taskoid/domain';
import { getLabel, listLabels, writeLabel } from '#core/index.js';
import type { AppDeps } from './composition.js';
import { parseWriteRequest } from './write-request.js';
import { requestContext, respond, respondVersioned, storedVersionedResponse } from './respond.js';

export const registerLabelRoutes = (app: Hono<{ Variables: { identity: Identity; sessionId: string | null } }>, deps: AppDeps) => {
  const ctxOf = (identity: Identity) => ({ identity, tenantCreationMode: deps.tenantCreationMode });
  app.get(API_PATHS.labels, async (c) => respond(c.req, await listLabels(ctxOf(c.get('identity')), c.req.query(), deps)));
  app.get(API_PATHS.labelGet, async (c) => respondVersioned(c.req, await getLabel(ctxOf(c.get('identity')), c.req.param('id'), deps)));
  app.post(API_PATHS.labelCreate, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeLabel(ctxOf(identity), 'create', null, body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.patch(API_PATHS.labelUpdate, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeLabel(ctxOf(identity), 'update', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.delete(API_PATHS.labelDelete, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeLabel(ctxOf(identity), 'delete', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.post(API_PATHS.labelRestore, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeLabel(ctxOf(identity), 'restore', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
};
