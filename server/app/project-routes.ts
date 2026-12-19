import type { Hono } from 'hono';
import { API_PATHS, emptyProjectInputSchema } from '@taskoid/contract';
import { validationDetails, ok, err, validation, type Identity } from '@taskoid/domain';
import { listProjects, getProject, listProjectChildren, getProjectChild, writeProject, writeStatus, writeSection } from '#core/index.js';
import type { AppDeps } from './composition.js';
import { parseWriteRequest } from './write-request.js';
import { requestContext, respond, respondVersioned, storedVersionedResponse } from './respond.js';

export const registerProjectRoutes = (app: Hono<{ Variables: { identity: Identity; sessionId: string | null } }>, deps: AppDeps) => {
  const ctxOf = (identity: Identity) => ({ identity, tenantCreationMode: deps.tenantCreationMode });
  app.get(API_PATHS.projects, async (c) => respond(c.req, await listProjects(ctxOf(c.get('identity')), c.req.query(), deps)));
  app.get(API_PATHS.projectGet, async (c) => respondVersioned(c.req, await getProject(ctxOf(c.get('identity')), c.req.param('id'), deps)));
  app.post(API_PATHS.projectCreate, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeProject(ctxOf(identity), 'create', null, body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.patch(API_PATHS.projectUpdate, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeProject(ctxOf(identity), 'update', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.delete(API_PATHS.projectDelete, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const parsed = emptyProjectInputSchema.safeParse(body);
    if (!parsed.success) return respond(c.req, err(validation('Expected an empty object', validationDetails(parsed.error))));
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeProject(ctxOf(identity), 'delete', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.post(API_PATHS.projectArchive, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const parsed = emptyProjectInputSchema.safeParse(body);
    if (!parsed.success) return respond(c.req, err(validation('Expected an empty object', validationDetails(parsed.error))));
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeProject(ctxOf(identity), 'archive', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.post(API_PATHS.projectRestore, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const parsed = emptyProjectInputSchema.safeParse(body);
    if (!parsed.success) return respond(c.req, err(validation('Expected an empty object', validationDetails(parsed.error))));
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeProject(ctxOf(identity), 'restore', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.post(API_PATHS.projectUnarchive, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const parsed = emptyProjectInputSchema.safeParse(body);
    if (!parsed.success) return respond(c.req, err(validation('Expected an empty object', validationDetails(parsed.error))));
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeProject(ctxOf(identity), 'unarchive', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.get(API_PATHS.statuses, async (c) => respond(c.req, await listProjectChildren(ctxOf(c.get('identity')), 'status', c.req.query(), deps)));
  app.get(API_PATHS.statusGet, async (c) => respondVersioned(c.req, await getProjectChild(ctxOf(c.get('identity')), 'status', c.req.param('id'), deps)));
  app.post(API_PATHS.statusCreate, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeStatus(ctxOf(identity), 'create', null, body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.patch(API_PATHS.statusUpdate, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeStatus(ctxOf(identity), 'update', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.delete(API_PATHS.statusDelete, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeStatus(ctxOf(identity), 'delete', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.get(API_PATHS.sections, async (c) => respond(c.req, await listProjectChildren(ctxOf(c.get('identity')), 'section', c.req.query(), deps)));
  app.get(API_PATHS.sectionGet, async (c) => respondVersioned(c.req, await getProjectChild(ctxOf(c.get('identity')), 'section', c.req.param('id'), deps)));
  app.post(API_PATHS.sectionCreate, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeSection(ctxOf(identity), 'create', null, body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.patch(API_PATHS.sectionUpdate, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeSection(ctxOf(identity), 'update', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.delete(API_PATHS.sectionDelete, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const parsed = emptyProjectInputSchema.safeParse(body);
    if (!parsed.success) return respond(c.req, err(validation('Expected an empty object', validationDetails(parsed.error))));
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeSection(ctxOf(identity), 'delete', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
  app.post(API_PATHS.sectionArchive, async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
    const parsed = emptyProjectInputSchema.safeParse(body);
    if (!parsed.success) return respond(c.req, err(validation('Expected an empty object', validationDetails(parsed.error))));
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await writeSection(ctxOf(identity), 'archive', c.req.param('id'), body, deps, request.value, (data) => storedVersionedResponse(c.req, ok(data)));
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    return new Response(result.value.response.body, { status: result.value.response.status, headers: {
      ...result.value.response.headers, ...(result.value.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
    } });
  });
};
