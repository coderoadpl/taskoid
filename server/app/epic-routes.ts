import type { Context, Hono } from 'hono';
import { API_PATHS } from '@taskoid/contract';
import { err, ok, validation, type AppError, type Identity, type Result } from '@taskoid/domain';
import { commitEpicBatch, getEpic, listEpics, recordImportedAudit, writeEpic, type AppliedWrite, type DryRun, type EpicCommand, type StoredResponse, type WriteRequest } from '#core/index.js';
import type { AppDeps } from './composition.js';
import { parseWriteRequest, readJsonBody } from './write-request.js';
import { requestContext, respond, respondVersioned, storedResponse } from './respond.js';

type EpicApp = Hono<{ Variables: { identity: Identity; sessionId: string | null } }>;
const WRITES: readonly (readonly ['POST' | 'PATCH' | 'DELETE', string, EpicCommand])[] = [
  ['POST', API_PATHS.epicCreate, 'create'], ['PATCH', API_PATHS.epicUpdate, 'update'], ['DELETE', API_PATHS.epicDelete, 'delete'],
  ['POST', API_PATHS.epicStart, 'start'], ['POST', API_PATHS.epicComplete, 'complete'], ['POST', API_PATHS.epicCancel, 'cancel'],
  ['POST', API_PATHS.epicReopen, 'reopen'], ['POST', API_PATHS.epicRestore, 'restore'],
];

export const registerEpicRoutes = (app: EpicApp, deps: AppDeps) => {
  const ctxOf = (identity: Identity) => ({ identity, tenantCreationMode: deps.tenantCreationMode });
  app.get(API_PATHS.epics, async (c) => respond(c.req, await listEpics(ctxOf(c.get('identity')), c.req.query(), deps)));
  app.get(API_PATHS.epicGet, async (c) => respondVersioned(c.req, await getEpic(ctxOf(c.get('identity')), c.req.param('id'), deps)));
  const storedWrite = (run: (ctx: ReturnType<typeof ctxOf>, body: unknown, request: WriteRequest, serialize: <T>(data: T) => StoredResponse, id: string) => Promise<Result<AppliedWrite | DryRun<unknown>, AppError>>) => async (c: Context<{ Variables: { identity: Identity; sessionId: string | null } }>) => {
    const body = await readJsonBody(c.req);
    if (!body.ok) return respond(c.req, body);
    const identity = c.get('identity');
    const request = parseWriteRequest(c.req.raw, body.value, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
    if (!request.ok) return respond(c.req, request);
    const result = await run(ctxOf(identity), body.value, request.value, (data) => storedResponse(c.req, ok(data)), c.req.param('id') ?? '');
    if (!result.ok) return respond(c.req, result);
    if ('dryRun' in result.value) return respond(c.req, ok(result.value));
    const { response, replayed } = result.value;
    return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
  };
  app.post(API_PATHS.epicBatch, storedWrite((ctx, body, request, serialize) => commitEpicBatch(ctx, body, deps, request, serialize)));
  app.post(API_PATHS.taskImportedAuditEvents, storedWrite((ctx, body, request, serialize, id) => recordImportedAudit(ctx, id, body, deps, request, serialize)));
  for (const [method, path, command] of WRITES) {
    app.on(method, path, async (c) => {
      const text = await c.req.text();
      let body: unknown = {};
      try { body = text === '' ? {} : JSON.parse(text); } catch { return respond(c.req, err(validation('Invalid JSON'))); }
      const identity = c.get('identity');
      const request = parseWriteRequest(c.req.raw, body, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
      if (!request.ok) return respond(c.req, request);
      const result = await writeEpic(ctxOf(identity), command, command === 'create' ? null : c.req.param('id') ?? '', body, deps, request.value, (data) => {
        const response = storedResponse(c.req, ok(data));
        response.headers['ETag'] = '"' + data.epic.version + '"';
        return response;
      });
      if (!result.ok) return respond(c.req, result);
      if ('dryRun' in result.value) return respond(c.req, ok(result.value));
      const { response, replayed } = result.value;
      return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
    });
  }
};
