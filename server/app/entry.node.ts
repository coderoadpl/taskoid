import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';

import { buildApp } from './app.js';
import { trustedProxyMatcher } from './auth-network.js';
import { nativePublicFetch } from './native-ingress.js';
import { createDeps } from './composition.js';
import { warnIfDistStale } from './dist-freshness.js';
import { loadEnv } from './env.js';
import { buildInternalApp } from './internal-app.js';
import { startServerObservability } from './observability.js';

startServerObservability();

const env = loadEnv();
const deps = createDeps(env);
const app = buildApp(deps);

const tailscale = env.TASKOID_AUTH_MODE === 'tailscale-single-owner';

if (!tailscale) {
  warnIfDistStale(env.WEB_DIST_DIR, process.cwd());

  // Same process serves the SPA build — one origin per tenant domain, no CORS.
  // Cache parity with the Vercel headers block (architecture §HTTP caching):
  // hashed assets are immutable; index.html carries Vercel's revalidate-always
  // default explicitly so a new deploy is picked up immediately on self-host too.
  const INDEX_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
  app.use(
    '*',
    serveStatic({
      root: env.WEB_DIST_DIR,
      onFound: (path, c) => {
        c.header(
          'cache-control',
          path.includes('/assets/') ? 'public, max-age=31536000, immutable' : INDEX_CACHE_CONTROL,
        );
      },
    }),
  );
  app.get(
    '*',
    serveStatic({
      path: `${env.WEB_DIST_DIR}/index.html`,
      onFound: (_path, c) => {
        c.header('cache-control', INDEX_CACHE_CONTROL);
      },
    }),
  );
}

if (env.ROLE !== 'worker') {
  const isTrustedProxy = trustedProxyMatcher(env.AUTH_TRUSTED_PROXIES);
  serve({ fetch: nativePublicFetch(app.fetch, tailscale, isTrustedProxy), port: env.PORT, hostname: tailscale ? '127.0.0.1' : '0.0.0.0' }, (info) => {
    console.log(`taskoid listening on http://localhost:${info.port}`);
  });
}

// Self-host control plane: the domain-check surface Caddy's on-demand TLS asks,
// on its own port reachable only on the compose container network (never
// published). Starts only when INTERNAL_PORT is set — dev/smoke/e2e/Vercel don't
// set it, so this endpoint exists on the self-host target alone.
if (env.INTERNAL_PORT !== undefined && env.ROLE !== 'worker') {
  serve({ fetch: buildInternalApp(deps).fetch, port: env.INTERNAL_PORT, hostname: env.INTERNAL_HOST }, (info) => {
    console.log(`taskoid internal control plane on :${info.port}`);
  });
}

if (env.ROLE !== 'web') {
  const reportJobError = (error: unknown) => console.error('taskoid worker:', error instanceof Error ? error.message : error);
  void deps.worker.start(new AbortController().signal, reportJobError).catch(reportJobError);
  console.log(`taskoid job worker started (ROLE=${env.ROLE})`);
}
