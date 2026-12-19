import type { Context, Hono } from 'hono';
import { API_PATHS } from '@taskoid/contract';
import { ok, type AppError, type Identity, type Result } from '@taskoid/domain';
import {
  addWorkLogEvent, deleteT3HostMapping, getWorkLog, linkWorkLogTask, linkWorkLogThread, listT3HostMappings, listWorkLogs, putT3HostMapping,
  routeWorkLog, updateWorkLog, upsertWorkLog,
  type AppliedWrite, type DryRun, type StoredResponse, type WriteRequest,
} from '#core/index.js';
import type { AppDeps } from './composition.js';
import { requestContext, respond, respondVersioned, storedResponse } from './respond.js';
import { parseWriteRequest, readJsonBody } from './write-request.js';

type Env = { Variables: { identity: Identity; sessionId: string | null } };
type WorkLogApp = Hono<Env>;
type Ctx = { identity: Identity; tenantCreationMode: AppDeps['tenantCreationMode'] };
type Write<O> = (ctx: Ctx, c: Context<Env>, body: unknown, request: WriteRequest, serialize: (data: O) => StoredResponse)
  => Promise<Result<AppliedWrite | DryRun<O>, AppError>>;

const param = (c: Context<Env>, name: string) => c.req.param(name) ?? '';

export const registerWorkLogRoutes = (app: WorkLogApp, deps: AppDeps) => {
  const ctx = (identity: Identity): Ctx => ({ identity, tenantCreationMode: deps.tenantCreationMode });
  const writeRoute = <O>(method: 'PUT' | 'PATCH' | 'POST' | 'DELETE', path: string, run: Write<O>, etag: (data: O) => string | null) => {
    app.on(method, path, async (c) => {
      const json = await readJsonBody(c.req);
      if (!json.ok) return respond(c.req, json);
      const identity = c.get('identity');
      const request = parseWriteRequest(c.req.raw, json.value, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
      if (!request.ok) return respond(c.req, request);
      const result = await run(ctx(identity), c, json.value, request.value, (data) => {
        const response = storedResponse(c.req, ok(data));
        const tag = etag(data);
        if (tag !== null) response.headers['ETag'] = tag;
        return response;
      });
      if (!result.ok) return respond(c.req, result);
      if ('dryRun' in result.value) return respond(c.req, ok(result.value));
      const { response, replayed } = result.value;
      return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
    });
  };
  const write = <O extends { workLog: { version: number } }>(method: 'PUT' | 'PATCH' | 'POST', path: string, run: Write<O>) =>
    writeRoute(method, path, run, (data) => `"${data.workLog.version}"`);

  app.get(API_PATHS.workLogs, async (c) => respond(c.req, await listWorkLogs(ctx(c.get('identity')), c.req.query(), deps)));
  app.get(API_PATHS.workLogGet, async (c) => respondVersioned(c.req, await getWorkLog(ctx(c.get('identity')), param(c, 'id'), deps, c.req.query())));
  write('PUT', API_PATHS.workLogUpsert, (context, c, body, request, serialize) =>
    upsertWorkLog(context, param(c, 'agentKind'), param(c, 'id'), body, deps, request, serialize));
  write('PATCH', API_PATHS.workLogUpdate, (context, c, body, request, serialize) => updateWorkLog(context, param(c, 'id'), body, deps, request, serialize));
  write('PUT', API_PATHS.workLogLinkTask, (context, c, body, request, serialize) =>
    linkWorkLogTask(context, param(c, 'id'), param(c, 'taskId'), body, deps, request, serialize));
  write('POST', API_PATHS.workLogEvent, (context, c, body, request, serialize) => addWorkLogEvent(context, param(c, 'id'), body, deps, request, serialize));
  write('POST', API_PATHS.workLogRoute, (context, c, body, request, serialize) => routeWorkLog(context, param(c, 'id'), body, deps, request, serialize));
  write('POST', API_PATHS.workLogLinkThread, (context, c, body, request, serialize) => linkWorkLogThread(context, param(c, 'id'), body, deps, request, serialize));
  app.get(API_PATHS.t3HostMappings, async (c) => respond(c.req, await listT3HostMappings(ctx(c.get('identity')), deps)));
  writeRoute('PUT', API_PATHS.t3HostMappingPut, (context, c, body, request, serialize) =>
    putT3HostMapping(context, param(c, 'id'), body, deps, request, serialize), (data: { mapping: { version: number } }) => `"${String(data.mapping.version)}"`);
  writeRoute('DELETE', API_PATHS.t3HostMappingDelete, (context, c, body, request, serialize) =>
    deleteT3HostMapping(context, param(c, 'id'), body, deps, request, serialize), () => null);
};
