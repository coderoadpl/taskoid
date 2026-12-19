import type { Hono } from 'hono';
import { API_PATHS } from '@taskoid/contract';
import { ok, type Identity } from '@taskoid/domain';
import { listComments, writeComment } from '#core/index.js';
import type { AppDeps } from './composition.js';
import { requestContext, respond, storedResponse } from './respond.js';
import { parseWriteRequest, readJsonBody } from './write-request.js';

type CommentApp = Hono<{ Variables: { identity: Identity; sessionId: string | null } }>;
const WRITES = [
  ['POST', API_PATHS.commentCreate, 'create'], ['PATCH', API_PATHS.commentUpdate, 'update'],
  ['DELETE', API_PATHS.commentDelete, 'delete'], ['POST', API_PATHS.commentRestore, 'restore'],
] as const;

export const registerCommentRoutes = (app: CommentApp, deps: AppDeps) => {
  const ctx = (identity: Identity) => ({ identity, tenantCreationMode: deps.tenantCreationMode });
  app.get(API_PATHS.taskComments, async (c) => respond(c.req, await listComments(ctx(c.get('identity')), c.req.param('id'), c.req.query(), deps)));
  for (const [method, path, action] of WRITES) {
    app.on(method, path, async (c) => {
      const json = await readJsonBody(c.req);
      if (!json.ok) return respond(c.req, json);
      const identity = c.get('identity');
      const request = parseWriteRequest(c.req.raw, json.value, { userId: identity.userId, sessionId: c.get('sessionId'), actorId: identity.actor?.id ?? null, apiTokenId: identity.apiTokenId }, requestContext(c.req).requestId);
      if (!request.ok) return respond(c.req, request);
      const result = await writeComment(ctx(identity), action, c.req.param('id'), json.value, deps, request.value, (data) => {
        const response = storedResponse(c.req, ok(data));
        response.headers['ETag'] = `"${data.comment.version}"`;
        return response;
      });
      if (!result.ok) return respond(c.req, result);
      if ('dryRun' in result.value) return respond(c.req, ok(result.value));
      const { response, replayed } = result.value;
      return new Response(response.body, { status: response.status, headers: { ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}) } });
    });
  }
};
