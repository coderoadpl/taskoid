import type { Hono } from 'hono';
import { API_ROUTES } from '@taskoid/contract';
import { err, ok, validation, type Identity } from '@taskoid/domain';
import { readPortfolio } from '#core/usecases/portfolio.js';
import type { AppDeps } from './composition.js';
import { respond } from './respond.js';

export const registerPortfolioRoute = (app: Hono<{ Variables: { identity: Identity; sessionId: string | null } }>, deps: AppDeps) => {
  const { path, contract } = API_ROUTES.portfolio;
  app.get(path, async (c) => {
    const query = contract.query.safeParse(c.req.query());
    if (!query.success) return respond(c.req, err(validation('Invalid portfolio query', query.error.flatten())));
    const result = await readPortfolio({ identity: c.get('identity'), tenantCreationMode: deps.tenantCreationMode }, query.data, deps);
    return respond(c.req, result.ok ? ok(contract.output.parse(result.value)) : result);
  });
};
