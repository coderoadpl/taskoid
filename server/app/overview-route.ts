import type { Hono } from 'hono';
import { API_ROUTES } from '@taskoid/contract';
import { ok, type Identity } from '@taskoid/domain';
import { readOverview } from '#core/usecases/overview.js';
import type { AppDeps } from './composition.js';
import { respond } from './respond.js';

export const registerOverviewRoute = (app: Hono<{ Variables: { identity: Identity; sessionId: string | null } }>, deps: AppDeps) => {
  const { path, contract } = API_ROUTES.overview;
  app.get(path, async (c) => {
    const result = await readOverview({ identity: c.get('identity'), tenantCreationMode: deps.tenantCreationMode }, c.req.query(), deps);
    return respond(c.req, result.ok ? ok(contract.output.parse(result.value)) : result);
  });
};
