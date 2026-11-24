import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { sectionWireSchema, labelWireSchema, taskGetOutputSchema, projectWireSchema, statusWireSchema, pageSchema, currentMeSchema, workspaceWireSchema, auditPageSchema, problemSchema, type Problem, taskCreateOutputSchema, tasksListOutputSchema, EXIT_CODE_BY_ERROR_CODE, publicCacheControl, trashPageSchema, auditRevertOutputSchema, taskBulkOutputSchema } from '@taskoid/contract';
import { decodePublicId } from '@taskoid/domain';
import { probeSignInCookies } from '@taskoid/auth-client';

import { fetchMagicLink, fetchPasswordResetLink } from './mailpit.js';

export const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
export const tsxBin = join(rootDir, 'node_modules/.bin/tsx');

export class SmokeFailure extends Error {}
export const fail = (message: string): never => {
  throw new SmokeFailure(message);
};
export function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new SmokeFailure(message);
}
export const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}
interface BoundedRun {
  readonly interrupt: (signal: NodeJS.Signals) => void;
  readonly kill: () => void;
}
const boundedRuns = new Set<BoundedRun>();
let interruptedBy: NodeJS.Signals | undefined;

const signalGroup = (pgid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(-pgid, signal);
  } catch {
    // The group is already gone.
  }
};

const releaseSupervisorSignals = (): void => {
  process.off('SIGINT', onSupervisorSignal);
  process.off('SIGTERM', onSupervisorSignal);
};

// A detached step no longer receives the terminal's Ctrl-C, so the supervisor forwards it and keeps
// the kill deadline; a second signal gives up on the grace period and exits at once.
function onSupervisorSignal(signal: NodeJS.Signals): void {
  if (interruptedBy === undefined) {
    interruptedBy = signal;
    for (const bounded of [...boundedRuns]) bounded.interrupt(signal);
    return;
  }
  for (const bounded of [...boundedRuns]) bounded.kill();
  releaseSupervisorSignals();
  process.kill(process.pid, signal);
}

const trackRun = (bounded: BoundedRun): void => {
  if (boundedRuns.size === 0) {
    process.on('SIGINT', onSupervisorSignal);
    process.on('SIGTERM', onSupervisorSignal);
  }
  boundedRuns.add(bounded);
};

const untrackRun = (bounded: BoundedRun): void => {
  boundedRuns.delete(bounded);
  if (boundedRuns.size === 0) releaseSupervisorSignals();
};

const signalExitCode = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

// A bounded command gets its own process group so the timeout reaches pg_dump/pg_restore too;
// SIGTERM comes first so the scripts' EXIT traps still delete their decrypted temp files.
export const run = (
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string = rootDir,
  timeoutMs?: number,
  killGraceMs = 5_000,
): Promise<Run> =>
  new Promise((resolve) => {
    if (timeoutMs !== undefined && interruptedBy !== undefined) {
      resolve({ code: signalExitCode(interruptedBy), stdout: '', stderr: `${cmd} ${args.join(' ')} was not started: the run was interrupted by ${interruptedBy}` });
      return;
    }
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: timeoutMs !== undefined });
    const pgid = timeoutMs === undefined ? undefined : child.pid;
    let stdout = '';
    let stderr = '';
    let stoppedWith: { code: number; reason: string } | undefined;
    let settled = false;
    const timers: NodeJS.Timeout[] = [];
    const bounded: BoundedRun | undefined = pgid === undefined ? undefined : {
      interrupt: (signal) => {
        stop(signal, signalExitCode(signal), `${cmd} ${args.join(' ')} was interrupted by ${signal}`);
      },
      kill: () => {
        signalGroup(pgid, 'SIGKILL');
      },
    };
    const settle = (result: Run): void => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      if (pgid !== undefined && bounded !== undefined) {
        if (stoppedWith !== undefined) signalGroup(pgid, 'SIGKILL');
        untrackRun(bounded);
      }
      resolve(stoppedWith === undefined
        ? result
        : { code: stoppedWith.code, stdout, stderr: `${stderr}${stoppedWith.reason}` });
    };
    const stop = (signal: NodeJS.Signals, code: number, reason: string): void => {
      if (pgid === undefined || stoppedWith !== undefined || settled) return;
      stoppedWith = { code, reason };
      signalGroup(pgid, signal);
      timers.push(setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle({ code, stdout, stderr });
      }, killGraceMs));
    };
    if (bounded !== undefined) {
      trackRun(bounded);
      timers.push(setTimeout(() => {
        stop('SIGTERM', 124, `${cmd} ${args.join(' ')} did not exit within ${String(timeoutMs)} ms`);
      }, timeoutMs));
    }
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (cause) => {
      settle({ code: 1, stdout, stderr: `${stderr}${String(cause)}` });
    });
    child.on('close', (code) => {
      settle({ code: code ?? 0, stdout, stderr });
    });
  });

const okEnvelope = z.object({ ok: z.literal(true), data: z.unknown() });
const errEnvelope = problemSchema;
const envelope = z.discriminatedUnion('ok', [okEnvelope, errEnvelope]);

const healthSchema = z.object({
  status: z.string(),
  database: z.string(),
  version: z.string(),
  sha: z.string(),
});
const todoItemSchema = z.object({ id: z.string(), title: z.string() });
const todosSchema = z.object({ todos: z.array(todoItemSchema) });
const addSchema = z.object({ todo: todoItemSchema });

const cardItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  board: z.string(),
  column: z.string(),
  position: z.number(),
  visited: z.array(z.string()),
});
const cardsSchema = z.object({ cards: z.array(cardItemSchema) });
const cardWriteSchema = z.object({ card: cardItemSchema });

const memberItemSchema = z.object({
  id: z.string(),
  email: z.string(),
  displayName: z.string().nullable(),
  tags: z.array(z.string()),
});
const membersSchema = z.object({ members: z.array(memberItemSchema) });
const memberEnsureSchema = z.object({ member: memberItemSchema, created: z.boolean() });
const memberExportSchema = z.object({
  exportedAt: z.string(),
  tenantId: z.string(),
  member: memberItemSchema,
});
const memberRemoveSchema = z.object({ memberId: z.string(), deleted: z.object({ members: z.number() }) });

const meSchema = z.object({
  email: z.string(),
  tenant: z.object({ slug: z.string(), memberId: z.string().nullable() }).nullable(),
});
const magicLinkFollowSchema = z.object({ signedIn: z.literal(true), email: z.string() });
const passwordResetRequestSchema = z.object({ requested: z.literal(true), email: z.string() });
const changePasswordSchema = z.object({ changed: z.literal(true), revokedOtherSessions: z.boolean() });

const staffItemSchema = z.object({
  id: z.string(),
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.string(),
});
const staffListSchema = z.object({ staff: z.array(staffItemSchema) });
const staffGrantSchema = z.object({ staff: staffItemSchema, granted: z.boolean() });
const staffRevokeSchema = z.object({ userId: z.string(), revoked: z.number() });

const readEnvelope = (result: Run, label: string): unknown => {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return fail(
      `${label}: stdout was not a JSON envelope.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }
};
const expectOk = (result: Run, label: string): unknown => {
  assert(
    result.code === 0,
    `${label}: expected exit 0, got ${result.code}.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  );
  const parsed = envelope.parse(readEnvelope(result, label));
  assert(parsed.ok, `${label}: expected an ok envelope, got an error.`);
  return parsed.data;
};
const expectError = (
  result: Run,
  label: string,
  exitCode: number,
  errorCode: string,
): Problem => {
  assert(
    result.code === exitCode,
    `${label}: expected exit ${exitCode}, got ${result.code}.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  );
  const parsed = envelope.parse(readEnvelope(result, label));
  assert(!parsed.ok, `${label}: expected an error envelope, got ok.`);
  assert(
    parsed.code === errorCode,
    `${label}: expected error code "${errorCode}", got "${parsed.code}".`,
  );
  return parsed;
};

export interface SmokeTarget {
  baseUrl: string;
  email: string;
  password: string;
  tenant: string;
  /** Deploy attestation: when set, health.sha must equal it (right deploy verified). */
  expectedSha?: string;
  /**
   * Mailpit HTTP-API base URL (local/CI only). When set, the magic-link phase
   * requests a link, recovers it from Mailpit and follows it. Absent for
   * `smoke:remote`, where a real relay delivers and there is no capture inbox —
   * the phase is skipped there.
   */
  mailpitApiUrl?: string;
}

/**
 * Security/caching headers are part of the runtime contract (architecture
 * §Security baseline, §HTTP caching): tenant-scoped JSON is never stored by
 * any cache, and the security headers must survive every deploy target.
 */
const assertResponseHeaders = async (baseUrl: string): Promise<void> => {
  const unauthorized = await fetch(`${baseUrl}/api/todos`);
  assert(unauthorized.status === 401, 'unauthenticated todos must return HTTP 401');
  assert(unauthorized.headers.get('content-type') === 'application/problem+json', 'unauthorized must be problem+json');
  const problem = problemSchema.parse(await unauthorized.json());
  assert(problem.code === 'unauthorized' && problem.status === 401, 'unauthorized problem must carry its code and HTTP status');
  assert(problem.requestId === unauthorized.headers.get('x-request-id'), 'problem request id must match its header');
  assert(unauthorized.headers.get('cache-control') === 'no-store', 'problems must never be cached');
  const response = await fetch(`${baseUrl}/api/health`);
  const cacheControl = response.headers.get('cache-control') ?? '(missing)';
  assert(
    cacheControl === 'no-store',
    `API cache-control must be "no-store", got "${cacheControl}"`,
  );
  const nosniff = response.headers.get('x-content-type-options') ?? '(missing)';
  assert(nosniff === 'nosniff', `x-content-type-options must be "nosniff", got "${nosniff}"`);
  const csp = response.headers.get('content-security-policy') ?? '(missing)';
  assert(
    csp.includes("script-src 'self'"),
    `content-security-policy must pin script-src 'self', got "${csp}"`,
  );
  // CSRF/CORS doctrine (architecture §Security baseline): no CORS middleware on
  // the authenticated /api/* surface, so no Access-Control-Allow-Origin may
  // appear. Mounting cors() here would regress the same-origin session boundary.
  const acao = response.headers.get('access-control-allow-origin');
  assert(
    acao === null,
    `authenticated /api/* must not enable CORS, got access-control-allow-origin: "${acao}"`,
  );
};

/**
 * The SPA shell must carry Vercel's revalidate-always default explicitly on
 * self-host (architecture §HTTP caching): hashed assets are immutable, but
 * index.html is served with `public, max-age=0, must-revalidate` so a new
 * deploy is picked up immediately. Parity with the `vercel.json` behaviour.
 */
const assertIndexHtmlCacheHeader = async (baseUrl: string): Promise<void> => {
  const response = await fetch(`${baseUrl}/`);
  assert(response.ok, `GET / (index.html) must serve the SPA shell, got ${response.status}`);
  const cacheControl = response.headers.get('cache-control') ?? '(missing)';
  assert(
    cacheControl === 'public, max-age=0, must-revalidate',
    `index.html cache-control must be "public, max-age=0, must-revalidate" (Vercel revalidate-always parity), got "${cacheControl}"`,
  );
};

/**
 * The session cookie's hardening is the load-bearing half of the CSRF/CORS
 * doctrine (architecture §Security baseline): the primary session boundary is
 * `SameSite=Lax` cookies on a same-origin SPA with **no** CORS middleware on the
 * authenticated `/api/*` surface — so a cross-site page cannot ride the session.
 * Adding `cors()` or relaxing `SameSite` would silently regress that boundary,
 * so we assert the attributes Better Auth actually emits on a live sign-in. The
 * sign-in is a raw POST (not the CLI, which authenticates by bearer token) so
 * the assertion reads the real `Set-Cookie` a browser would receive. `Secure` is
 * required only on https — it is off by design on plaintext `*.localhost` dev.
 */
const assertSessionCookieHardening = async (target: SmokeTarget): Promise<void> => {
  const { baseUrl } = target;
  const probe = await probeSignInCookies(baseUrl, {
    email: target.email,
    password: target.password,
  });
  assert(probe.ok, `sign-in for the cookie assertion failed: ${probe.status} ${probe.body}`);
  const cookies = probe.setCookie;
  const sessionCookie = cookies.find((cookie) => /session_token=/i.test(cookie));
  assert(
    sessionCookie !== undefined,
    `sign-in set no session cookie; Set-Cookie: ${cookies.join(' | ') || '(none)'}`,
  );
  const attributes = sessionCookie.split(';').map((part) => part.trim().toLowerCase());
  assert(attributes.includes('httponly'), `session cookie must be HttpOnly: ${sessionCookie}`);
  assert(
    attributes.includes('samesite=lax'),
    `session cookie must be SameSite=Lax (the CSRF boundary): ${sessionCookie}`,
  );
  const isHttps = new URL(baseUrl).protocol === 'https:';
  assert(
    attributes.includes('secure') === isHttps,
    `session cookie Secure flag must match the transport (https=${isHttps}): ${sessionCookie}`,
  );
};

const publicDiscoverySchema = z.object({ slug: z.string(), contentVersion: z.string() });
const publicProfileSchema = z.object({
  slug: z.string(),
  displayName: z.string(),
  contentVersion: z.string(),
});

/**
 * The public contract group (US-028, FR-23/FR-24, §Public surface): unauthenticated
 * GET, open CORS on this prefix ONLY, cacheable via the one shared helper, and
 * content-version-keyed busting. The requests carry a FOREIGN `Origin` header —
 * the curl-from-another-origin CORS proof — and assert `Access-Control-Allow-Origin`
 * is echoed as `*`, while an error stays uncached and the authenticated
 * `/api/health` surface remains CORS-closed under the same foreign Origin.
 */
const assertPublicSurface = async (baseUrl: string, tenant: string): Promise<void> => {
  const foreignOrigin = 'https://someone-elses-site.example';
  const readOk = async (res: Response, label: string): Promise<unknown> => {
    const parsed = envelope.parse(await res.json());
    assert(parsed.ok, `${label}: expected an ok envelope, got an error.`);
    return parsed.data;
  };
  // The Vercel CDN consumes the shared-cache directives at the edge and strips
  // them from the client-visible header, so behind Vercel the literal helper
  // string can never be observed. The platform-appropriate attestation is
  // stronger: the stripped remainder must survive AND a repeat request must be
  // served from the edge cache (x-vercel-cache HIT/STALE) — proof the CDN
  // actually consumed the helper's directives. Direct-to-origin (local smoke,
  // docker-smoke) keeps the literal equality.
  const assertPublicCache = async (
    res: Response,
    profile: Parameters<typeof publicCacheControl>[0],
    refetch: () => Promise<Response>,
    label: string,
  ): Promise<void> => {
    const got = res.headers.get('cache-control');
    if (res.headers.get('x-vercel-id') === null) {
      assert(
        got === publicCacheControl(profile),
        `${label} cache-control must be the ${profile} helper output, got "${got}"`,
      );
      return;
    }
    assert(
      got === 'public, max-age=0',
      `${label} behind the Vercel CDN must keep "public, max-age=0" after edge directives are consumed, got "${got}"`,
    );
    const repeat = await refetch();
    await repeat.arrayBuffer();
    const edge = repeat.headers.get('x-vercel-cache');
    assert(
      edge === 'HIT' || edge === 'STALE',
      `${label} must be edge-cached behind Vercel; expected x-vercel-cache HIT/STALE on a repeat request, got "${edge}"`,
    );
  };

  const discoveryRes = await fetch(`${baseUrl}/api/public/tenants/${tenant}`, {
    headers: { origin: foreignOrigin },
  });
  assert(discoveryRes.status === 200, `public discovery must be 200, got ${discoveryRes.status}`);
  assert(
    discoveryRes.headers.get('access-control-allow-origin') === '*',
    `public discovery must open CORS, got "${discoveryRes.headers.get('access-control-allow-origin')}"`,
  );
  await assertPublicCache(
    discoveryRes,
    'discovery',
    () => fetch(`${baseUrl}/api/public/tenants/${tenant}`, { headers: { origin: foreignOrigin } }),
    'public discovery',
  );
  const discovery = publicDiscoverySchema.parse(await readOk(discoveryRes, 'public discovery'));
  assert(discovery.slug === tenant, `public discovery echoed the wrong slug: ${discovery.slug}`);

  const profileRes = await fetch(
    `${baseUrl}/api/public/tenants/${tenant}/v/${discovery.contentVersion}`,
    { headers: { origin: foreignOrigin } },
  );
  assert(profileRes.status === 200, `public profile must be 200, got ${profileRes.status}`);
  assert(
    profileRes.headers.get('access-control-allow-origin') === '*',
    `public profile must open CORS, got "${profileRes.headers.get('access-control-allow-origin')}"`,
  );
  await assertPublicCache(
    profileRes,
    'profile',
    () =>
      fetch(`${baseUrl}/api/public/tenants/${tenant}/v/${discovery.contentVersion}`, {
        headers: { origin: foreignOrigin },
      }),
    'public profile',
  );
  const profile = publicProfileSchema.parse(await readOk(profileRes, 'public profile'));
  assert(
    profile.slug === tenant && profile.displayName.length > 0,
    `public profile carried the wrong safe fields: ${JSON.stringify(profile)}`,
  );

  const preflight = await fetch(`${baseUrl}/api/public/tenants/${tenant}/v/${discovery.contentVersion}`, {
    method: 'OPTIONS',
    headers: { origin: foreignOrigin, 'access-control-request-method': 'GET' },
  });
  assert(
    preflight.headers.get('access-control-allow-origin') === '*',
    `public CORS preflight must echo the origin as *, got "${preflight.headers.get('access-control-allow-origin')}"`,
  );

  const unknownRes = await fetch(`${baseUrl}/api/public/tenants/ghost-${randomUUID().slice(0, 8)}`, {
    headers: { origin: foreignOrigin },
  });
  assert(unknownRes.status === 404, `unknown public tenant must be 404, got ${unknownRes.status}`);
  assert(
    unknownRes.headers.get('cache-control') === 'no-store',
    `an errored public response must stay no-store, got "${unknownRes.headers.get('cache-control')}"`,
  );
  const unknownBody = envelope.parse(await unknownRes.json());
  assert(!unknownBody.ok, 'unknown public tenant must return an error envelope.');
  assert(
    unknownBody.code === 'not_found',
    `unknown public tenant must be not_found, got "${unknownBody.code}"`,
  );

  // The separation proof: the SAME foreign Origin against the authenticated
  // surface must NOT enable CORS (architecture §Security baseline).
  const authedRes = await fetch(`${baseUrl}/api/health`, { headers: { origin: foreignOrigin } });
  assert(
    authedRes.headers.get('access-control-allow-origin') === null,
    `authenticated /api/* must stay CORS-closed under a foreign Origin, got "${authedRes.headers.get('access-control-allow-origin')}"`,
  );
};

/**
 * The runtime contract every deploy target must satisfy, driven purely through
 * the CLI: health → sign-in → todos list/add/list → cards add/list/move (→done)
 * (verifying the moved card persists at its new column and index) → the team
 * board (add lands in todo → illegal todo→done rejected with a named rule at
 * exit 2 → the full legal chain todo→in-dev→review→done at exit 0 → list
 * surfaces board + visited) → members (ensure → idempotent re-ensure → list →
 * export → remove, each run creating and removing its own uniquely-emailed
 * member) → staff (FR-8: register a second account → owner grants it admin →
 * idempotent re-grant → the granted user lists todos as admin → admin-cannot-grant
 * (exit 4) → last-owner-revoke blocked (exit 2) → revoke → the revoked user loses
 * tenant access (exit 7), self-cleaning) → account change-password on a scratch
 * account with two live sessions (`--sign-out-other-sessions` keeps the changing
 * CLI session usable, revokes the other one, and retires the old password) →
 * unauthorized (exit 3), plus the security/caching response headers and the
 * session-cookie hardening assertion.
 *
 * Non-self-poisoning property (architecture §Environments, smoke-account
 * doctrine): every card this run creates is parked in an **unbounded** column
 * (`done` on both boards — absent from `TEAM_WIP_LIMITS`) before the run ends, so
 * repeated production runs can never saturate the `in-dev`/`review` WIP limits
 * and turn the deploy gate false-red.
 * `homes` collects the temp HOME dirs so the caller can clean them up.
 */
export const driveCli = async (target: SmokeTarget, homes: string[]): Promise<void> => {
  const { baseUrl } = target;
  await assertResponseHeaders(baseUrl);
  await assertIndexHtmlCacheHeader(baseUrl);
  await assertSessionCookieHardening(target);
  await assertPublicSurface(baseUrl, target.tenant);
  const authedHome = mkdtempSync(join(tmpdir(), 'smoke-cli-'));
  const anonHome = mkdtempSync(join(tmpdir(), 'smoke-anon-'));
  homes.push(authedHome, anonHome);
  const cli = (args: string[], home: string): Promise<Run> =>
    run(tsxBin, ['packages/cli/src/main.ts', ...args], { HOME: home });

  const health = healthSchema.parse(
    expectOk(await cli(['--json', '--api-url', baseUrl, 'health'], authedHome), 'health'),
  );
  assert(
    health.status === 'ok' && health.database === 'up',
    `health degraded: status=${health.status} database=${health.database}`,
  );
  // Deploy attestation: prove this smoke ran against the exact commit the deploy
  // event carried, closing the "smoke verified the wrong deployment" class.
  if (target.expectedSha !== undefined) {
    assert(
      health.sha === target.expectedSha,
      `health SHA mismatch: expected ${target.expectedSha}, deployment reports ${health.sha}`,
    );
  }

  expectOk(
    await cli(
      ['--json', '--api-url', baseUrl, 'login', '--email', target.email, '--password', target.password],
      authedHome,
    ),
    'login',
  );

  const listTasks = async (label: string, ...args: string[]) =>
    tasksListOutputSchema.parse(
      expectOk(await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'task', 'list', ...args], authedHome), label),
    );
  const addTask = async (title: string, key = randomUUID()) =>
    taskCreateOutputSchema.parse(
      expectOk(await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, '--idempotency-key', key, 'task', 'add', title], authedHome), 'task add'),
    );

  const me = currentMeSchema.parse(expectOk(await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'me'], authedHome), 'me'));
  assert(me.workspace.id.startsWith('wsp_') && me.actor.id.startsWith('act_') && me.inboxProjectId.startsWith('prj_'), 'me must expose workspace, actor and Inbox public ids');
  await probeWorkspaceSettings(me, async (args) => expectOk(
    await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, ...args], authedHome), 'workspace settings probe',
  ));

  const tasksBefore = await listTasks('task list (before)', '--all');
  await probeProjectCatalog(async (args) => expectOk(
    await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, ...args], authedHome), 'project catalog probe',
  ));

  const taskTitle = 'Pierwsze zadanie';
  const taskKey = randomUUID();
  const createdTask = await addTask(taskTitle, taskKey);
  const replay = await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, '--idempotency-key', taskKey, 'task', 'add', taskTitle], authedHome);
  assert(JSON.stringify(expectOk(replay, 'task replay')) === JSON.stringify(createdTask), 'task replay must return the original task');
  assert(z.object({ idempotentReplayed: z.literal(true) }).safeParse(JSON.parse(replay.stdout)).success, 'task replay must expose the replay header in JSON');
  assert(/^INB-[1-9][0-9]*$/.test(createdTask.task.ref) && createdTask.task.projectId === me.inboxProjectId && createdTask.task.statusCategory === 'unstarted', 'title-only task must land in Inbox with its default status and INB ref');
  const addedLabel = labelWireSchema.parse(expectOk(await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'label', 'add', 'Smoke-' + randomUUID()], authedHome), 'label add'));
  const attached = taskCreateOutputSchema.parse(expectOk(await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'task', 'add', 'Label smoke', '--label', addedLabel.id], authedHome), 'task attach label'));
  expectOk(await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'label', 'rename', addedLabel.id, addedLabel.name + '-renamed'], authedHome), 'label rename');
  const shown = taskGetOutputSchema.parse(expectOk(await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'task', 'show', attached.task.ref], authedHome), 'task show ref'));
  assert(shown.labels.some((l) => l.id === addedLabel.id && l.name === addedLabel.name + '-renamed'), 'task read must resolve the current label name');
  const firstShown = taskGetOutputSchema.parse(expectOk(await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'task', 'show', createdTask.task.ref], authedHome), 'task show Inbox ref'));
  assert(firstShown.task.id === createdTask.task.id, 'Inbox ref must resolve to the created task');
  const audit = auditPageSchema.parse(expectOk(await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'audit', 'list', '--all'], authedHome), 'audit list'));
  const taskEvents = audit.items.filter((event) => event.entityId === createdTask.task.id);
  assert(taskEvents.length === 1 && taskEvents[0]?.action === 'task.create' && taskEvents[0].source === 'cli', 'a retried CLI write must have exactly one cli audit event');
  assert(createdTask.task.title === taskTitle, 'task add echoed the wrong title');
  const taskUuid = decodePublicId('tsk', createdTask.task.id);
  assert(taskUuid !== null && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]/.test(taskUuid), 'task add must generate a UUIDv7 behind its public tsk id');
  const tasksAfter = await listTasks('task list (after)', '--all');
  assert(tasksAfter.nextCursor === null, 'task list --all must end on a null nextCursor');
  assert(tasksAfter.items.some((task) => task.id === createdTask.task.id), 'the added task did not persist');
  assert(tasksAfter.items.length === tasksBefore.items.length + 2, 'each task add must create exactly one row');
  const firstPage = await listTasks('task list (page 1)', '--limit', '1');
  assert(firstPage.items.length === 1 && firstPage.nextCursor !== null, 'a one-row page must carry a nextCursor');
  const secondPage = await listTasks('task list (page 2)', '--limit', '1', '--cursor', firstPage.nextCursor);
  assert(
    secondPage.items.length === 1 && secondPage.items[0]?.id === tasksAfter.items[1]?.id,
    'the cursor must continue right after the first page',
  );
  expectError(
    await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'task', 'list'], anonHome),
    'anonymous task list',
    EXIT_CODE_BY_ERROR_CODE.unauthorized,
    'unauthorized',
  );

  const taskCall = (args: string[]) => cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, ...args], authedHome);
  const parent = taskCreateOutputSchema.parse(expectOk(await taskCall(['task', 'add', 'Smoke parent']), 'parent create')).task;
  const child = taskCreateOutputSchema.parse(expectOk(await taskCall(['task', 'add', 'Smoke child', '--parent', parent.id]), 'child create')).task;
  const openChildren = await taskCall(['task', 'complete', parent.id]);
  expectError(openChildren, 'parent with open subtasks', 6, 'conflict');
  assert(z.object({ details: z.object({ reason: z.literal('open_subtasks') }) }).safeParse(JSON.parse(openChildren.stdout)).success, 'parent conflict must name open_subtasks');
  expectOk(await taskCall(['task', 'complete', parent.id, '--cascade', 'complete']), 'cascade complete');
  for (const id of [parent.id, child.id]) {
    const completed = taskGetOutputSchema.parse(expectOk(await taskCall(['task', 'show', id]), 'completed task')).task;
    assert(completed.statusCategory === 'completed' && completed.completedAt !== null, 'cascade must persist every child completion');
  }
  const reopened = taskCreateOutputSchema.parse(expectOk(await taskCall(['task', 'reopen', parent.id]), 'parent reopen')).task;
  assert(reopened.completedAt === null, 'reopen must clear completedAt');
  const sections = [];
  for (const name of ['Smoke first', 'Smoke second']) sections.push(sectionWireSchema.parse(expectOk(await taskCall(['section', 'add', '--project-id', parent.projectId, '--name', name]), 'smoke section')));
  for (const section of sections) {
    const moved = taskCreateOutputSchema.parse(expectOk(await taskCall(['task', 'move', parent.id, '--section', section.id]), 'section move')).task;
    assert(moved.statusId === reopened.statusId && moved.sectionId === section.id, 'moving between sections must not change status');
  }
  expectError(await taskCall(['task', 'update', parent.id, '--title', 'Stale', '--if-match', '"1"']), 'stale If-Match update', 6, 'precondition_failed');
  await probeTrashRevertBulk(taskCall, authedHome);

  const before = todosSchema.parse(
    expectOk(
      await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'todo', 'list'], authedHome),
      'todo list (before)',
    ),
  );

  const title = `smoke check ${randomUUID()}`;
  const added = addSchema.parse(
    expectOk(
      await cli(
        ['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'todo', 'add', title],
        authedHome,
      ),
      'todo add',
    ),
  );
  assert(added.todo.title === title, `todo add echoed the wrong title: ${added.todo.title}`);

  const after = todosSchema.parse(
    expectOk(
      await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'todo', 'list'], authedHome),
      'todo list (after)',
    ),
  );
  assert(
    after.todos.some((todo) => todo.id === added.todo.id),
    'the added todo did not appear in the second list',
  );
  assert(
    after.todos.length === before.todos.length + 1,
    `expected exactly one more todo (${before.todos.length} -> ${after.todos.length})`,
  );

  const cardTitle = `smoke card ${randomUUID()}`;
  const addedCard = cardWriteSchema.parse(
    expectOk(
      await cli(
        ['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'card', 'add', '--column', 'doing', cardTitle],
        authedHome,
      ),
      'card add',
    ),
  );
  assert(
    addedCard.card.title === cardTitle && addedCard.card.column === 'doing',
    `card add echoed the wrong card: ${JSON.stringify(addedCard.card)}`,
  );

  const cardsAfterAdd = cardsSchema.parse(
    expectOk(
      await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'card', 'list'], authedHome),
      'card list (after add)',
    ),
  );
  assert(
    cardsAfterAdd.cards.some((card) => card.id === addedCard.card.id && card.column === 'doing'),
    'the added card did not appear in "doing" in the card list',
  );

  const movedCard = cardWriteSchema.parse(
    expectOk(
      await cli(
        [
          '--json',
          '--api-url',
          baseUrl,
          '--tenant',
          target.tenant,
          'card',
          'move',
          addedCard.card.id,
          '--to',
          'todo',
          '--index',
          '0',
        ],
        authedHome,
      ),
      'card move',
    ),
  );
  assert(
    movedCard.card.column === 'todo' && movedCard.card.position === 0,
    `card move did not land at todo#0: ${JSON.stringify(movedCard.card)}`,
  );

  const cardsAfterMove = cardsSchema.parse(
    expectOk(
      await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'card', 'list'], authedHome),
      'card list (after move)',
    ),
  );
  const persisted = cardsAfterMove.cards.find((card) => card.id === addedCard.card.id);
  assert(persisted !== undefined, 'the moved card vanished from the card list');
  assert(
    persisted.column === 'todo' && persisted.position === 0,
    `the moved card did not persist at todo#0: ${JSON.stringify(persisted)}`,
  );

  // Park the personal card in `done` (unbounded — the personal board has no WIP
  // limits) so this run leaves nothing that a later run's WIP guard could trip.
  const parkedCard = cardWriteSchema.parse(
    expectOk(
      await cli(
        ['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'card', 'move', addedCard.card.id, '--to', 'done'],
        authedHome,
      ),
      'personal card move to done',
    ),
  );
  assert(
    parkedCard.card.column === 'done',
    `personal card did not park in done: ${JSON.stringify(parkedCard.card)}`,
  );

  // --- team board: ordered columns + WIP limits, enforced server-side ---
  const teamTitle = `smoke team ${randomUUID()}`;
  const teamCard = cardWriteSchema.parse(
    expectOk(
      await cli(
        ['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'card', 'add', '--board', 'team', teamTitle],
        authedHome,
      ),
      'team card add',
    ),
  );
  assert(
    teamCard.card.board === 'team' &&
      teamCard.card.column === 'todo' &&
      teamCard.card.visited.includes('todo'),
    `team card add did not land in todo on the team board: ${JSON.stringify(teamCard.card)}`,
  );

  // Illegal: todo -> done skips the ordered path — rejected (validation, exit 2), rule named.
  const rejected = expectError(
    await cli(
      [
        '--json',
        '--api-url',
        baseUrl,
        '--tenant',
        target.tenant,
        'card',
        'move',
        teamCard.card.id,
        '--board',
        'team',
        '--to',
        'done',
      ],
      authedHome,
    ),
    'illegal team move todo->done',
    EXIT_CODE_BY_ERROR_CODE.validation,
    'validation',
  );
  assert(
    rejected.detail.includes('rule'),
    `illegal team move did not name the broken rule: ${rejected.detail}`,
  );

  // Legal: walk the full ordered chain todo -> in-dev -> review -> done (exit 0
  // each). The run leaves the card in `done`, which is absent from
  // TEAM_WIP_LIMITS (unbounded), so repeated production runs never accumulate in
  // the bounded `in-dev`/`review` columns and can never trip a WIP guard.
  const teamMove = async (to: string, label: string): Promise<void> => {
    const moved = cardWriteSchema.parse(
      expectOk(
        await cli(
          ['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'card', 'move', teamCard.card.id, '--board', 'team', '--to', to],
          authedHome,
        ),
        label,
      ),
    );
    assert(moved.card.column === to, `${label} did not land in ${to}: ${JSON.stringify(moved.card)}`);
  };
  await teamMove('in-dev', 'legal team move todo->in-dev');
  await teamMove('review', 'legal team move in-dev->review');
  await teamMove('done', 'legal team move review->done');

  const teamCards = cardsSchema.parse(
    expectOk(
      await cli(
        ['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'card', 'list', '--board', 'team'],
        authedHome,
      ),
      'team card list',
    ),
  );
  const teamPersisted = teamCards.cards.find((card) => card.id === teamCard.card.id);
  assert(teamPersisted !== undefined, 'the team card vanished from the team board list');
  assert(
    teamPersisted.board === 'team' &&
      teamPersisted.column === 'done' &&
      ['todo', 'in-dev', 'review'].every((column) => teamPersisted.visited.includes(column)),
    `team card list did not surface board/visited correctly: ${JSON.stringify(teamPersisted)}`,
  );

  // --- members: the staff-managed end-customer roster (ensure→list→export→remove) ---
  // Self-contained and non-self-poisoning: each run ensures a uniquely-emailed
  // member and removes it before finishing, so repeated production runs leave the
  // roster exactly as they found it.
  const memberArgs = (...args: string[]): string[] => [
    '--json',
    '--api-url',
    baseUrl,
    '--tenant',
    target.tenant,
    'member',
    ...args,
  ];
  const memberEmail = `smoke-${randomUUID()}@example.com`;

  const ensured = memberEnsureSchema.parse(
    expectOk(
      await cli(memberArgs('ensure', memberEmail, '--name', 'Smoke Member', '--tag', 'smoke'), authedHome),
      'member ensure',
    ),
  );
  assert(
    ensured.created && ensured.member.email === memberEmail,
    `member ensure did not create ${memberEmail}: ${JSON.stringify(ensured)}`,
  );

  const reEnsured = memberEnsureSchema.parse(
    expectOk(await cli(memberArgs('ensure', memberEmail), authedHome), 'member ensure (idempotent)'),
  );
  assert(
    !reEnsured.created && reEnsured.member.id === ensured.member.id,
    `member ensure was not idempotent by (tenant, email): ${JSON.stringify(reEnsured)}`,
  );

  const memberList = membersSchema.parse(
    expectOk(await cli(memberArgs('list'), authedHome), 'member list'),
  );
  assert(
    memberList.members.some((m) => m.id === ensured.member.id),
    'the ensured member did not appear in the member list',
  );

  const exported = memberExportSchema.parse(
    expectOk(await cli(memberArgs('export', ensured.member.id), authedHome), 'member export'),
  );
  assert(
    exported.member.email === memberEmail && exported.tenantId.length > 0,
    `member export dumped the wrong member: ${JSON.stringify(exported)}`,
  );

  const removed = memberRemoveSchema.parse(
    expectOk(await cli(memberArgs('remove', ensured.member.id), authedHome), 'member remove'),
  );
  assert(
    removed.memberId === ensured.member.id && removed.deleted.members === 1,
    `member remove did not report the cascade: ${JSON.stringify(removed)}`,
  );

  const afterRemove = membersSchema.parse(
    expectOk(await cli(memberArgs('list'), authedHome), 'member list (after remove)'),
  );
  assert(
    !afterRemove.members.some((m) => m.id === ensured.member.id),
    'the removed member is still present in the roster',
  );

  // --- magic link + member binding (US-026): provision a member, sign them in
  // via a passwordless magic link, and prove the provisioned (null userId) member
  // row is claimed on first sign-in. The real smtp adapter delivers to a local
  // Mailpit (no dev transport); the link is recovered over Mailpit's HTTP API and
  // followed, exactly as a human would from the inbox. Skipped for smoke:remote
  // (a real relay delivers there, no capture inbox). Self-cleaning: the
  // provisioned member is removed before finishing; the magic sign-in creates one
  // account (unique email) as the only residue.
  if (target.mailpitApiUrl !== undefined) {
    const mailpitApiUrl = target.mailpitApiUrl;
    const magicEmail = `smoke-magic-${randomUUID()}@example.com`;
    const magicHome = mkdtempSync(join(tmpdir(), 'smoke-magic-'));
    homes.push(magicHome);

    const provisioned = memberEnsureSchema.parse(
      expectOk(await cli(memberArgs('ensure', magicEmail, '--name', 'Magic Smoke'), authedHome), 'magic member ensure'),
    );
    assert(
      provisioned.created && provisioned.member.email === magicEmail,
      `magic member was not provisioned: ${JSON.stringify(provisioned)}`,
    );

    expectOk(
      await cli(['--json', '--api-url', baseUrl, 'login-link', '--email', magicEmail], magicHome),
      'magic link request',
    );
    const link = await fetchMagicLink(mailpitApiUrl, magicEmail);
    const followed = magicLinkFollowSchema.parse(
      expectOk(
        await cli(['--json', '--api-url', baseUrl, 'login-link', '--email', magicEmail, '--link', link], magicHome),
        'magic link follow',
      ),
    );
    assert(followed.email === magicEmail, `magic link signed in the wrong email: ${followed.email}`);

    const magicMe = meSchema.parse(
      expectOk(
        await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'whoami'], magicHome),
        'magic whoami',
      ),
    );
    assert(
      magicMe.email === magicEmail &&
        magicMe.tenant?.slug === target.tenant &&
        magicMe.tenant?.memberId === provisioned.member.id,
      `magic-link sign-in did not bind the provisioned member: ${JSON.stringify(magicMe)}`,
    );

    expectOk(await cli(memberArgs('remove', provisioned.member.id), authedHome), 'magic member cleanup');

    // --- password reset, request half: the CLI owns it because it is a plain
    // POST. The answer is identical for an address with an account and one
    // without (no enumeration oracle), so the only proof that the known address
    // was served is the mail Mailpit captured. The token is deliberately left
    // unconsumed — completing the reset happens in the web app, which the e2e
    // gate drives end to end.
    const resetRequested = passwordResetRequestSchema.parse(
      expectOk(
        await cli(['--json', '--api-url', baseUrl, 'account', 'request-password-reset', '--email', target.email], magicHome),
        'password reset request',
      ),
    );
    assert(resetRequested.email === target.email, `password reset requested for the wrong email: ${resetRequested.email}`);
    const resetLink = await fetchPasswordResetLink(mailpitApiUrl, target.email);
    assert(
      decodeURIComponent(resetLink).includes(`callbackURL=${baseUrl}/reset-password`),
      `the reset mail did not point at the app's reset form: ${resetLink}`,
    );

    expectOk(
      await cli(
        ['--json', '--api-url', baseUrl, 'account', 'request-password-reset', '--email', `nobody-${randomUUID()}@example.com`],
        magicHome,
      ),
      'password reset request for an unknown address',
    );
  }

  // --- staff (FR-8): owner grants a second REGISTERED user admin, then revokes ---
  // Self-cleaning: the grant is revoked before the run ends, so tenant_admins is
  // left as found. The second account is registered under a unique email (FR-8
  // grants an account that must ALREADY exist — no invitations) and is the only
  // residue; it holds no access after the revoke.
  const adminHome = mkdtempSync(join(tmpdir(), 'smoke-admin-'));
  homes.push(adminHome);
  const adminEmail = `smoke-admin-${randomUUID()}@example.com`;
  const staffArgs = (...args: string[]): string[] => [
    '--json',
    '--api-url',
    baseUrl,
    '--tenant',
    target.tenant,
    'staff',
    ...args,
  ];

  expectOk(
    await cli(
      ['--json', '--api-url', baseUrl, 'register', '--name', 'Smoke Admin', '--email', adminEmail, '--password', 'smoke-admin-1234'],
      adminHome,
    ),
    'register second user',
  );

  // Granting an email with no account is refused (no invitations, exit 5).
  expectError(
    await cli(staffArgs('grant', `nobody-${randomUUID()}@example.com`), authedHome),
    'staff grant unknown email',
    EXIT_CODE_BY_ERROR_CODE.not_found,
    'not_found',
  );

  const granted = staffGrantSchema.parse(expectOk(await cli(staffArgs('grant', adminEmail), authedHome), 'staff grant'));
  assert(
    granted.granted && granted.staff.role === 'admin' && granted.staff.email === adminEmail,
    `staff grant did not create the admin: ${JSON.stringify(granted)}`,
  );

  const reGranted = staffGrantSchema.parse(
    expectOk(await cli(staffArgs('grant', adminEmail), authedHome), 'staff grant (idempotent)'),
  );
  assert(!reGranted.granted, `staff grant was not idempotent on re-grant: ${JSON.stringify(reGranted)}`);

  const roster = staffListSchema.parse(expectOk(await cli(staffArgs('list'), authedHome), 'staff list'));
  assert(
    roster.staff.some((s) => s.email === adminEmail && s.role === 'admin') &&
      roster.staff.some((s) => s.role === 'owner'),
    `staff list did not surface the owner + new admin: ${JSON.stringify(roster.staff)}`,
  );

  // The granted user can now act as admin: list todos in the tenant.
  expectOk(
    await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'todo', 'list'], adminHome),
    'granted admin lists todos',
  );

  // Granting is owner-only: the admin is forbidden (exit 4).
  expectError(
    await cli(staffArgs('grant', adminEmail), adminHome),
    'admin cannot grant (owner-only)',
    EXIT_CODE_BY_ERROR_CODE.forbidden,
    'forbidden',
  );

  // Lockout guard: the sole owner cannot revoke themselves (validation, exit 2).
  expectError(
    await cli(staffArgs('revoke', '--email', target.email), authedHome),
    'last-owner revoke blocked',
    EXIT_CODE_BY_ERROR_CODE.validation,
    'validation',
  );

  const revoked = staffRevokeSchema.parse(
    expectOk(await cli(staffArgs('revoke', '--email', adminEmail), authedHome), 'staff revoke'),
  );
  assert(revoked.revoked === 1, `staff revoke did not remove exactly one grant: ${JSON.stringify(revoked)}`);

  expectError(
    await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'todo', 'list'], adminHome),
    'revoked admin loses tenant access',
    EXIT_CODE_BY_ERROR_CODE.workspace_not_found,
    'workspace_not_found',
  );

  // --- account change-password: the CLI keeps the session it changed from ---
  // `--sign-out-other-sessions` makes Better Auth delete EVERY session of the
  // user — the calling one included — and mint a replacement, so a CLI that
  // ignores the rotated `set-auth-token` signs itself out. The proof runs on two
  // live sessions of one scratch account: after the change the changing session's
  // next authenticated call still succeeds while the other one is unauthorized,
  // and the superseded password no longer authorizes a change. The account is
  // scratch (unique email, no tenant access, never the shared demo credentials
  // the rest of this run depends on), so nothing has to be changed back and a
  // production run leaves only an access-less residue, like the staff phase.
  const passwordHome = mkdtempSync(join(tmpdir(), 'smoke-password-'));
  const otherSessionHome = mkdtempSync(join(tmpdir(), 'smoke-password-other-'));
  homes.push(passwordHome, otherSessionHome);
  const passwordEmail = `smoke-password-${randomUUID()}@example.com`;
  const supersededPassword = 'smoke-password-1234';
  const rotatedPassword = 'smoke-password-5678';
  const changePasswordArgs = (...args: string[]): string[] => [
    '--json',
    '--api-url',
    baseUrl,
    'account',
    'change-password',
    ...args,
  ];

  expectOk(
    await cli(
      ['--json', '--api-url', baseUrl, 'register', '--name', 'Smoke Password', '--email', passwordEmail, '--password', supersededPassword],
      passwordHome,
    ),
    'register the password-change account',
  );

  expectOk(
    await cli(
      ['--json', '--api-url', baseUrl, 'login', '--email', passwordEmail, '--password', supersededPassword],
      otherSessionHome,
    ),
    'second session login',
  );
  const otherBefore = meSchema.parse(
    expectOk(await cli(['--json', '--api-url', baseUrl, 'whoami'], otherSessionHome), 'second session whoami'),
  );
  assert(
    otherBefore.email === passwordEmail,
    `the second session holds the wrong account: ${JSON.stringify(otherBefore)}`,
  );

  const changed = changePasswordSchema.parse(
    expectOk(
      await cli(
        changePasswordArgs(
          '--current-password',
          supersededPassword,
          '--new-password',
          rotatedPassword,
          '--sign-out-other-sessions',
        ),
        passwordHome,
      ),
      'account change-password',
    ),
  );
  assert(
    changed.revokedOtherSessions,
    `change-password did not report the revoke: ${JSON.stringify(changed)}`,
  );

  const survivor = meSchema.parse(
    expectOk(
      await cli(['--json', '--api-url', baseUrl, 'whoami'], passwordHome),
      'whoami on the session that changed the password',
    ),
  );
  assert(
    survivor.email === passwordEmail,
    `the changing CLI session did not survive its own password change: ${JSON.stringify(survivor)}`,
  );

  expectError(
    await cli(['--json', '--api-url', baseUrl, 'whoami'], otherSessionHome),
    'the other session was revoked',
    EXIT_CODE_BY_ERROR_CODE.unauthorized,
    'unauthorized',
  );

  expectError(
    await cli(
      changePasswordArgs('--current-password', supersededPassword, '--new-password', rotatedPassword),
      passwordHome,
    ),
    'the superseded password no longer authorizes a change',
    EXIT_CODE_BY_ERROR_CODE.validation,
    'validation',
  );

  // Public surface via the CLI with NO session: anonHome holds no token, so
  // `public profile` proves the group is reachable unauthenticated (US-028).
  const publicProfile = publicProfileSchema.parse(
    expectOk(
      await cli(['--json', '--api-url', baseUrl, 'public', 'profile', target.tenant], anonHome),
      'public profile (no session)',
    ),
  );
  assert(
    publicProfile.slug === target.tenant && publicProfile.displayName.length > 0,
    `CLI public profile echoed the wrong safe fields: ${JSON.stringify(publicProfile)}`,
  );

  expectError(
    await cli(['--json', '--api-url', baseUrl, '--tenant', target.tenant, 'todo', 'list'], anonHome),
    'unauthorized todo list',
    EXIT_CODE_BY_ERROR_CODE.unauthorized,
    'unauthorized',
  );
};

const probeTrashRevertBulk = async (taskCall: (args: string[]) => Promise<Run>, home: string): Promise<void> => {
  const listed = async () => tasksListOutputSchema.parse(expectOk(await taskCall(['task', 'list', '--all']), 'task list')).items.map((task) => task.id);
  const doomed = taskCreateOutputSchema.parse(expectOk(await taskCall(['task', 'add', 'Smoke trash']), 'trash fixture')).task;
  expectOk(await taskCall(['task', 'delete', doomed.ref]), 'task delete');
  assert(!(await listed()).includes(doomed.id), 'a deleted task must leave task list');
  const trash = trashPageSchema.parse(expectOk(await taskCall(['trash', 'list', '--type', 'task', '--all']), 'trash list'));
  assert(trash.items.some((item) => item.id === doomed.id && item.deletedByActorId !== null), 'a deleted task must appear in trash list with its deleting actor');
  const restored = taskCreateOutputSchema.parse(expectOk(await taskCall(['task', 'restore', doomed.id]), 'task restore')).task;
  assert(restored.id === doomed.id && (await listed()).includes(doomed.id), 'task restore must bring the same task back');

  expectOk(await taskCall(['task', 'update', doomed.id, '--title', 'Smoke trash renamed']), 'task rename');
  const audit = auditPageSchema.parse(expectOk(await taskCall(['audit', 'list', '--all']), 'audit list for revert'));
  const rename = audit.items.filter((event) => event.entityId === doomed.id && event.action === 'task.update').at(-1);
  assert(rename !== undefined, 'the rename must be audited');
  const reverted = auditRevertOutputSchema.parse(expectOk(await taskCall(['audit', 'revert', rename.id]), 'audit revert'));
  assert(reverted.revertedEventId === rename.id && 'title' in reverted.entity && reverted.entity.title === 'Smoke trash', 'audit revert must restore the previous title');

  const before = await listed();
  const file = join(home, 'bulk-ops.json');
  writeFileSync(file, JSON.stringify([
    { clientItemId: 'one', op: 'create', input: { title: 'Smoke bulk one' } },
    { clientItemId: 'two', op: 'create', input: { title: 'Smoke bulk two' } },
    { clientItemId: 'bad', op: 'update', id: doomed.id, input: { title: '' } },
  ]));
  const rejected = expectError(await taskCall(['task', 'bulk', '--file', file]), 'atomic bulk with an invalid op', EXIT_CODE_BY_ERROR_CODE.validation, 'validation');
  assert(JSON.stringify(rejected.details).includes('"bad"'), 'atomic bulk must report the failing clientItemId');
  assert((await listed()).length === before.length, 'a rejected atomic bulk must change nothing');
  const partial = taskBulkOutputSchema.parse(expectOk(await taskCall(['task', 'bulk', '--file', file, '--partial']), 'partial bulk'));
  assert(partial.results.filter((result) => result.ok).length === 2 && partial.results.some((result) => !result.ok && result.clientItemId === 'bad'), 'partial bulk must apply the two valid ops and report the invalid one');
  assert((await listed()).length === before.length + 2, 'partial bulk must create exactly two tasks');
};

export const probeWorkspaceSettings = async (
  me: z.infer<typeof currentMeSchema>, command: (args: string[]) => Promise<unknown>, key: string = randomUUID(),
): Promise<void> => {
  const before = workspaceWireSchema.parse(await command(['workspace', 'show']));
  const locale = before.locale === 'pl' ? 'en' : 'pl';
  try {
    const updated = workspaceWireSchema.parse(await command(['--idempotency-key', key, 'workspace', 'update', '--locale', locale]));
    const shown = workspaceWireSchema.parse(await command(['workspace', 'show']));
    assert(updated.locale === locale && shown.locale === locale, 'workspace locale must change and round-trip');
    const audit = auditPageSchema.parse(await command(['audit', 'list', '--all']));
    const events = audit.items.filter((event) => event.idempotencyKey === key);
    const event = events[0];
    assert(events.length === 1 && event?.action === 'workspace.update' && event.entityId === me.workspace.id
      && event.actorId === me.actor.id && event.changes.length === 1 && event.changes[0]?.field === 'locale'
      && event.changes[0].before === before.locale && event.changes[0].after === locale,
    'workspace update must write exactly one matching attributed audit event');
  } finally {
    const restored = workspaceWireSchema.parse(await command(['--idempotency-key', randomUUID(), 'workspace', 'update', '--locale', before.locale]));
    assert(restored.locale === before.locale, 'workspace locale must be restored');
  }
};

export const probeProjectCatalog = async (command: (args: string[]) => Promise<unknown>) => {
  const usedKeys = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = pageSchema(projectWireSchema).parse(await command(['project', 'list', '--include-archived', '--limit', '200', ...(cursor ? ['--cursor', cursor] : [])]));
    for (const project of page.items) usedKeys.add(project.key);
    cursor = page.nextCursor;
  } while (cursor !== null);
  let key = 'SMOKE';
  for (let index = 0; usedKeys.has(key); index++) {
    assert(index < 26 ** 4, 'smoke project key space exhausted');
    let suffix = ''; let value = index;
    for (let digit = 0; digit < 4; digit++) { suffix = String.fromCharCode(65 + value % 26) + suffix; value = Math.floor(value / 26); }
    key = 'SM' + suffix;
  }
  const createKey = randomUUID();
  const project = projectWireSchema.parse(await command(['--idempotency-key', createKey, 'project', 'add', '--key', key, '--name', 'Smoke project']));
  const statuses = pageSchema(statusWireSchema).parse(await command(['status', 'list', '--project-id', project.id]));
  assert(statuses.items.length === 6, 'new CLI project must have six default statuses');
  const review = statuses.items.find((status) => status.name === 'Review');
  assert(review !== undefined, 'new project must include Review');
  const renameKey = randomUUID();
  const renamed = statusWireSchema.parse(await command(['--idempotency-key', renameKey, 'status', 'update', review.id, '--name', 'Peer review']));
  assert(renamed.id === review.id && renamed.name === 'Peer review' && renamed.category === 'started', 'status rename must preserve identity and category');
  const archiveKey = randomUUID();
  const archived = projectWireSchema.parse(await command(['--idempotency-key', archiveKey, 'project', 'archive', project.id]));
  assert(archived.archivedAt !== null, 'CLI archive must archive the project');
  const audit = auditPageSchema.parse(await command(['audit', 'list', '--all']));
  for (const [idempotencyKey, expected] of [[createKey, 7], [renameKey, 1], [archiveKey, 1]] as const) {
    const events = audit.items.filter((event) => event.idempotencyKey === idempotencyKey);
    assert(events.length === expected && new Set(events.map((event) => event.entityId)).size === expected, 'catalog write must audit each entity exactly once');
  }
  console.log('  projects CLI: create + six defaults + rename + archive + one audit event per entity — PASS');
};
