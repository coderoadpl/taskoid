import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';

import { buildApp } from './app.js';
import { trustedProxyMatcher } from './auth-network.js';
import { nativePublicFetch } from './native-ingress.js';
import { createNodeRuntime } from './composition.js';
import { warnIfDistStale } from './dist-freshness.js';
import { loadEnv } from './env.js';
import { buildInternalApp } from './internal-app.js';
import { startServerObservability } from './observability.js';
import { createInflightRequests, createShutdown, exitProcess, SHUTDOWN_DEFAULTS, SHUTDOWN_SIGNALS, type HttpListener, type RunningWorker } from './shutdown.js';

const flushTelemetry = startServerObservability();

const env = loadEnv();
const { deps, closeDb } = createNodeRuntime(env);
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

const listeners: HttpListener[] = [];
const requests = createInflightRequests();

if (env.ROLE !== 'worker') {
  const isTrustedProxy = trustedProxyMatcher(env.AUTH_TRUSTED_PROXIES);
  listeners.push(serve({ fetch: requests.trackFetch(nativePublicFetch(app.fetch, tailscale, isTrustedProxy)), port: env.PORT, hostname: tailscale ? '127.0.0.1' : '0.0.0.0' }, (info) => {
    console.log(`taskoid listening on http://localhost:${info.port}`);
  }));
}

// Self-host control plane: the domain-check surface Caddy's on-demand TLS asks,
// on its own port reachable only on the compose container network (never
// published). Starts only when INTERNAL_PORT is set — dev/smoke/e2e/Vercel don't
// set it, so this endpoint exists on the self-host target alone.
if (env.INTERNAL_PORT !== undefined && env.ROLE !== 'worker') {
  listeners.push(serve({ fetch: requests.trackFetch(buildInternalApp(deps).fetch), port: env.INTERNAL_PORT, hostname: env.INTERNAL_HOST }, (info) => {
    console.log(`taskoid internal control plane on :${info.port}`);
  }));
}

let worker: RunningWorker | null = null;

if (env.ROLE !== 'web') {
  const reportJobError = (error: unknown) => console.error('taskoid worker:', error instanceof Error ? error.message : error);
  const controller = new AbortController();
  worker = { controller, done: deps.worker.start(controller.signal, reportJobError).catch(reportJobError) };
  console.log(`taskoid job worker started (ROLE=${env.ROLE})`);
}

const shutdown = createShutdown({
  listeners,
  requestsSettled: requests.settled,
  worker,
  closeDb,
  flushTelemetry,
  ...SHUTDOWN_DEFAULTS,
  exit: exitProcess,
  log: (message) => console.log(message),
});

for (const signal of SHUTDOWN_SIGNALS) process.on(signal, () => void shutdown(signal));
