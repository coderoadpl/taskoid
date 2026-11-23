import { Hono } from 'hono';

import { err, internal, notFound, validation } from '@taskoid/domain';

import { captureServerException } from './observability.js';
import { requestContext, requestIdMiddleware, respond } from './respond.js';
import { recordException, telemetryMiddleware } from './telemetry.js';

import { runBackfillBatch, type BackfillPort, type TenantDomainRepository } from '#core/index.js';

/**
 * The internal control-plane app, mounted ONLY by the self-host entry
 * (`entry.node.ts`) on a SEPARATE port (`INTERNAL_PORT`). In the compose stack
 * that port is reachable only on the private container network — never published
 * to the host — so these routes cannot be hit from the public internet.
 * Network-internal isolation beats path-obscurity: even a routing mistake on the
 * public app can't expose this surface, because it does not run in the public app
 * at all.
 *
 * Surfaces:
 *   - `GET /internal/domain-check` — Caddy's `on_demand_tls { ask }` before
 *     issuing a certificate: 200 only for a verified `tenant_domains` row.
 *   - `POST /internal/backfills/:name` — one batch of a registered backfill
 *     (§Backfills, C4). Cron-driven; each call processes a bounded page and
 *     persists a checkpoint, so repeated calls drive it to completion.
 */
export const buildInternalApp = (deps: {
  tenantDomains: TenantDomainRepository;
  backfills: BackfillPort;
}) => {
  const app = new Hono();

  app.use('*', telemetryMiddleware);
  app.use('*', requestIdMiddleware);

  app.get('/internal/domain-check', async (c) => {
    const domain = c.req.query('domain')?.trim().toLowerCase();
    if (!domain) return respond(c.req.raw, err(validation('Missing domain')));
    const match = await deps.tenantDomains.findByDomain(domain);
    return match ? c.text('ok', 200) : respond(c.req.raw, err(notFound('Unknown domain')));
  });

  app.post('/internal/backfills/:name', async (c) => {
    const result = await runBackfillBatch(c.req.param('name'), parseLimit(c.req.query('limit')), {
      backfills: deps.backfills,
    });
    if (result.ok) return c.json(result.value, 200);
    return respond(c.req.raw, result);
  });

  app.onError((error, c) => {
    const appError = internal();
    recordException(error);
    captureServerException(error, { appError, identity: undefined, requestId: requestContext(c.req.raw).requestId });
    return respond(c.req.raw, err(appError));
  });
  app.notFound((c) => respond(c.req.raw, err(notFound())));

  return app;
};

/** Batch size per invocation: default 100, capped at 1000, floored at 1. */
export const parseLimit = (raw: string | undefined): number => {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return 100;
  return Math.min(parsed, 1000);
};
