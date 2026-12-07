import type { Context, Env, Hono } from 'hono';
import { cors } from 'hono/cors';

import {
  API_ROUTES,
  buildOpenApiDocument,
  PUBLIC_API_PREFIX,
  PUBLIC_API_ROUTES,
  publicCacheControl,
  publicVersionSchema,
} from '@taskoid/contract';
import { canonicalSlugSchema, err, ok, validation } from '@taskoid/domain';
import { getPublicTenantProfile } from '#core/index.js';

import type { AppDeps } from './composition.js';
import { LLMS_TXT, LLMS_TXT_PATH, ROOT_OPENAPI_PATH } from './llms-txt.js';
import { respond } from './respond.js';
import { APP_VERSION } from './version.js';

const openApiDocument = buildOpenApiDocument(APP_VERSION);

// Discovery and public profiles must precede identity resolution so anonymous
// consumers can discover the contract without a session.
export const registerDiscoveryRoutes = <E extends Env>(app: Hono<E>): void => {
  app.on(['GET', 'OPTIONS'], API_ROUTES.openapi.path, cors({ origin: '*', allowMethods: ['GET'] }));
  app.get(API_ROUTES.openapi.path, (c) => c.json(openApiDocument, 200, {
    'Cache-Control': publicCacheControl('discovery'),
  }));
  app.on(['GET', 'OPTIONS'], ROOT_OPENAPI_PATH, cors({ origin: '*', allowMethods: ['GET'] }));
  app.get(ROOT_OPENAPI_PATH, (c) => c.json(openApiDocument, 200, {
    'Cache-Control': publicCacheControl('discovery'),
  }));
  app.on(['GET', 'OPTIONS'], LLMS_TXT_PATH, cors({ origin: '*', allowMethods: ['GET'] }));
  app.get(LLMS_TXT_PATH, (c) => c.body(LLMS_TXT, 200, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Cache-Control': publicCacheControl('discovery'),
  }));
};

export const registerPublicRoutes = <E extends Env>(
  app: Hono<E>,
  deps: Pick<AppDeps, 'tenants'>,
): void => {
  app.use(`${PUBLIC_API_PREFIX}/*`, cors({ origin: '*', allowMethods: ['GET'] }));

  app.get(PUBLIC_API_ROUTES.tenantDiscovery.path, async (c: Context) => {
    const slug = canonicalSlugSchema.safeParse(c.req.param('slug'));
    if (!slug.success) return respond(c.req, err(validation('Invalid tenant slug', slug.error.flatten())));
    const result = await getPublicTenantProfile({ slug: slug.data }, deps);
    if (!result.ok) return respond(c.req, result);
    return respond(c.req,
      ok({ slug: result.value.slug, contentVersion: result.value.contentVersion }),
      publicCacheControl('discovery'),
    );
  });

  app.get(PUBLIC_API_ROUTES.tenantProfile.path, async (c: Context) => {
    const slug = canonicalSlugSchema.safeParse(c.req.param('slug'));
    if (!slug.success) return respond(c.req, err(validation('Invalid tenant slug', slug.error.flatten())));
    // The path version is a CACHE KEY, not a content selector: the server always
    // returns current content and echoes the current version, so a consumer that
    // requested a stale key sees the bust in the body. Its format is validated
    // only, so a junk key is a 400 (uncached) rather than a cached garbage entry.
    const version = publicVersionSchema.safeParse(c.req.param('version'));
    if (!version.success) {
      return respond(c.req, err(validation('Invalid content version', version.error.flatten())));
    }
    const result = await getPublicTenantProfile({ slug: slug.data }, deps);
    return respond(c.req, result, result.ok ? publicCacheControl('profile') : 'no-store');
  });
};
