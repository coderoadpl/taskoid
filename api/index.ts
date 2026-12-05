import type { IncomingMessage, ServerResponse } from 'node:http';

import { getRequestListener } from '@hono/node-server';

import { buildApp } from '../server/app/app.js';
import { createDeps } from '../server/app/composition.js';
import { loadEnv } from '../server/app/env.js';
import { startServerObservability } from '../server/app/observability.js';

// Contain the vendor name at the platform boundary (architecture §Layers:
// provider names live only in adapters and this platform entry). The app reads
// the neutral APP_COMMIT_SHA; Vercel injects VERCEL_GIT_COMMIT_SHA per deploy.
process.env.APP_COMMIT_SHA ??= process.env.VERCEL_GIT_COMMIT_SHA;

const flush = startServerObservability();
const app = buildApp(createDeps(loadEnv('serverless')));
const handler = getRequestListener(app.fetch);

// Requires NODEJS_HELPERS=0 on the Vercel project: with helpers on, the
// runtime drains the request stream to parse req.body and every POST hangs
// waiting for a body that never arrives. With helpers off this is the plain
// node-style (req, res) contract; keep the explicit two-parameter signature.
export default async function nodeHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    await handler(req, res);
  } finally {
    if (flush) await flush();
  }
}
