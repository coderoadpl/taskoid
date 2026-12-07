import type { Hono } from 'hono';
import { API_ROUTES } from '@taskoid/contract';
import { ok, type Identity } from '@taskoid/domain';
import { readAgentFeed } from '#core/usecases/agent-feed.js';
import type { AppDeps } from './composition.js';
import { respond } from './respond.js';

export const registerAgentFeedRoute = (app: Hono<{ Variables: { identity: Identity; sessionId: string | null } }>, deps: AppDeps) => {
  const { path, contract } = API_ROUTES.agentFeed;
  app.get(path, async (c) => {
    const result = await readAgentFeed({ identity: c.get('identity'), tenantCreationMode: deps.tenantCreationMode }, c.req.query(), deps);
    return respond(c.req, result.ok ? ok(contract.output.parse(result.value)) : result);
  });
};
