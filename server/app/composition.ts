import { createCommentRepository } from '#adapters/db/comments-repository.js';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import type { ProjectCatalog } from '#core/index.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { provisionWorkspace, type WorkspaceRepository } from '#core/index.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';

import { createDb, createDbHandle, type Db } from '#adapters/db/client.js';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createSyncSnapshotReader } from '#adapters/db/sync-snapshot-repository.js';
import { createChangeFeed } from '#adapters/db/change-feed-repository.js';
import { createMaintenanceRepository, createTrashRepository } from '#adapters/db/trash-repository.js';
import { createPostgresJobQueue } from '#adapters/jobs/queue.js';
import { runJobWorker } from '#adapters/jobs/worker.js';
import { runJob, scheduleMaintenance, type JobsPort, type MaintenancePort, type TrashRepository } from '#core/index.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createEpicRepository } from '#adapters/db/epics-repository.js';
import { createPortfolioRepository } from '#adapters/db/portfolio-repository.js';
import type { PortfolioRepository } from '#core/portfolio-port.js';
import { createOverviewRepository } from '#adapters/db/overview-repository.js';
import { createWorkLogRepository } from '#adapters/db/work-logs-repository.js';
import type { OverviewRepository } from '#core/overview-port.js';
import { createAgentFeedRepository } from '#adapters/db/agent-feed-repository.js';
import type { AgentFeedRepository } from '#core/agent-feed-port.js';
import type { WorkLogRepository } from '#core/work-log-port.js';
import { createCardRepository } from '#adapters/db/cards-repository.js';
import { createMemberRepository } from '#adapters/db/members-repository.js';
import { createStaffRepository, createUserDirectory } from '#adapters/db/staff-repository.js';
import {
  createHealthPort,
  createTenantAccessReader,
  createTenantDomainRepository,
  createTenantRepository,
  createTodoRepository,
} from '#adapters/db/repositories.js';
import { createBackfillRepository } from '#adapters/db/backfill-repository.js';
import { createAuth, createAuthPort, type Auth, type GoogleSettings, type TogetherSettings } from '#adapters/auth/create-auth.js';
import { togetherRedirectUri, type TogetherSignInEvent } from '#adapters/auth/together-plugin.js';
import { createUpstreamOidc } from '#adapters/auth/upstream-oidc.js';
import { createSesEmailPort } from '#adapters/email/ses.js';
import { createSmtpEmailPort } from '#adapters/email/smtp.js';
import { createCaddyDomainPort } from '#adapters/domain-provisioning/caddy.js';
import { createNoopDomainPort } from '#adapters/domain-provisioning/noop.js';
import { createVercelDomainPort } from '#adapters/domain-provisioning/vercel.js';
import type {
  AuthPort,
  AuditRepository,
  ChangeFeed,
  SyncSnapshotReader,
  BackfillPort,
  CardRepository,
  Clock,
  DomainPort,
  EmailPort,
  HealthPort,
  IdGenerator,
  MemberRepository,
  StaffRepository,
  TenantAccessReader,
  TenantDomainRepository,
  TenantRepository,
  TodoRepository,
  TaskRepository,
  CommentRepository,
  EpicRepository,
  UserDirectory,
} from '#core/index.js';

import { createApiTokenRepository } from '#adapters/db/api-token-repository.js';
import { createApiTokenCrypto } from '#adapters/auth/api-token-crypto.js';
import { createOAuthCrypto } from '#adapters/auth/oauth-crypto.js';
import { createOAuthRepository } from '#adapters/db/oauth-repository.js';
import type { OAuthRepository, OAuthSettings, RateLimiter } from '#core/oauth-port.js';
import { createRateLimiter } from '#adapters/db/rate-limiter.js';
import type { ApiTokenRepository, ApiTokenSettings } from '#core/api-token-port.js';
import { parseTokenPeppers } from '#core/config.js';
import { createApiTokenAuthPort } from './api-token-auth.js';
import { createTailscaleOwnerReader } from '#adapters/db/tailscale-owner-repository.js';
import { createLocalApiPeerLookup } from '#adapters/tailscale/local-api-peer-lookup.js';
import type { TailnetPeerLookup } from '#core/tailnet-peer-port.js';
import { trustedProxyMatcher, type TrustedProxyMatcher } from './auth-network.js';
import { readTailscaleSettings, readTogetherSettings, type Env } from './env.js';
import type { TailscaleOwner } from './tailscale-owner.js';

export interface LiveStreamSettings {
  pollMs: number;
  heartbeatMs: number;
  retryMs: number;
  maxPerIdentity: number;
  recheckMs: number;
  maxQueuedBytes: number;
}

export const LIVE_STREAM_DEFAULTS: LiveStreamSettings = {
  pollMs: 1000, heartbeatMs: 25_000, retryMs: 3000, maxPerIdentity: 6, recheckMs: 5000, maxQueuedBytes: 1024 * 1024,
};

export interface AppDeps {
  auth: Auth | null;
  tailscaleOwner: TailscaleOwner | null;
  catalog: ProjectCatalog;
  workspaces: WorkspaceRepository;
  authPort: AuthPort;
  apiTokens: ApiTokenRepository;
  apiTokenSettings: ApiTokenSettings | null;
  oauth: OAuthRepository;
  oauthSettings: OAuthSettings | null;
  oauthRateLimiter: RateLimiter | null;
  isTrustedProxy: TrustedProxyMatcher;
  todos: TodoRepository;
  tasks: TaskRepository;
  comments: CommentRepository;
  epics: EpicRepository;
  portfolio: PortfolioRepository;
  overview: OverviewRepository;
  agentFeed: AgentFeedRepository;
  workLogs: WorkLogRepository;
  audit: AuditRepository;
  changes: ChangeFeed;
  syncSnapshots: SyncSnapshotReader;
  /** Null on Vercel: a serverless function cannot hold a stream open, so clients poll `changes`. */
  liveStream: LiveStreamSettings | null;
  trash: TrashRepository;
  maintenance: MaintenancePort;
  jobs: JobsPort;
  worker: { start: (signal: AbortSignal, onError: (error: unknown) => void) => Promise<void> };
  cards: CardRepository;
  members: MemberRepository;
  staff: StaffRepository;
  users: UserDirectory;
  tenantDomains: TenantDomainRepository;
  /** Domain provisioning/verification: vercel or caddy per target, noop elsewhere. */
  domainPort: DomainPort;
  /**
   * Outbound email: the real `smtp` relay (dev/CI point it at a local Mailpit
   * that captures sends) or Amazon SES direct (`ses`). There is no dev transport;
   * dev magic links are read from Mailpit's UI/API, not an in-app route.
   */
  email: EmailPort | null;
  /** Whether Google social sign-in is wired (FR-26); surfaced to the login page. */
  googleEnabled: boolean;
  signIn: SignInConfig;
  /** The public CNAME/IP a tenant points a custom domain at, surfaced by US-019. */
  domainTarget: { cname: string | null; ip: string | null };
  tenants: TenantRepository;
  tenantAccess: TenantAccessReader;
  health: HealthPort;
  /** C4 batch backfill executor substrate (§Backfills). */
  backfills: BackfillPort;
  /**
   * The shared secret gating the public backfill route on Vercel (no private
   * INTERNAL_PORT there); null → the public route does not mount. Self-host runs
   * the same executor on the network-isolated internal app instead.
   */
  backfillSecret: string | null;
  ids: IdGenerator;
  clock: Clock;
  baseDomain: string;
  publicProtocol: string;
  tenantCreationMode: Env['TENANT_CREATION'];
  /** Build attestation surfaced by the health routes; 'unknown' outside a deploy. */
  commitSha: string;
}

/**
 * Composition root — the ONLY place where env decides which adapters run.
 * Platform names (vercel, neon) may appear here and in adapters, never in core.
 */
// Exported for unit tests: selecting the adapter must be testable without
// constructing the full graph — a real Better Auth instance eagerly queries
// tenant_domains for trustedOrigins, which has no database on the check runner.
export const selectDomainPort = (env: Env): DomainPort => {
  // `vercel` is never inferred from running on Vercel (the platform env carries no
  // API token): selecting it without its credentials is a composition error, not a
  // deploy that silently stops attaching tenant domains.
  if (env.DOMAIN_PROVISIONER === 'vercel') {
    if (!env.VERCEL_TOKEN || !env.VERCEL_PROJECT_ID) {
      throw new Error('DOMAIN_PROVISIONER=vercel requires VERCEL_TOKEN and VERCEL_PROJECT_ID');
    }
    return createVercelDomainPort({
      token: env.VERCEL_TOKEN,
      projectId: env.VERCEL_PROJECT_ID,
      ...(env.VERCEL_TEAM_ID === undefined ? {} : { teamId: env.VERCEL_TEAM_ID }),
    });
  }
  if (env.DOMAIN_PROVISIONER === 'caddy') {
    return createCaddyDomainPort({
      targetCname: env.SELF_HOST_TARGET_CNAME,
      targetIp: env.SELF_HOST_TARGET_IP,
    });
  }
  return createNoopDomainPort();
};

/**
 * Selects the outbound-email transport (composition root). `ses` (Amazon SES
 * direct) fails fast when its AWS credential block is absent — selecting it
 * without keys is a composition error, not a silent no-delivery. `smtp` (the
 * default) needs only a host, which is defaulted to the dev/CI Mailpit; an open
 * relay authenticates no one, so SMTP user/pass are optional. `none` selects no
 * port at all, so nothing can pretend to have delivered a link.
 */
export const selectEmailPort = (env: Env): EmailPort | null => {
  if (env.EMAIL_TRANSPORT === 'none') return null;
  if (env.EMAIL_TRANSPORT === 'ses') {
    if (!env.AWS_REGION || !env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) {
      throw new Error('EMAIL_TRANSPORT=ses requires AWS_REGION, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY');
    }
    return createSesEmailPort({
      region: env.AWS_REGION,
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      from: env.EMAIL_FROM,
    });
  }
  if (!env.SMTP_HOST) throw new Error('EMAIL_TRANSPORT=smtp requires SMTP_HOST');
  return createSmtpEmailPort({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    ...(env.SMTP_USER === undefined ? {} : { user: env.SMTP_USER }),
    ...(env.SMTP_PASS === undefined ? {} : { pass: env.SMTP_PASS }),
    from: env.EMAIL_FROM,
  });
};

/**
 * Tenant subdomains and verified custom domains are trusted over https alone.
 * `localhost` is the exception the dev flow needs: browsers reject `Secure`
 * cookies there anyway, so `acme.localhost:46317` and the caddy-fronted
 * plain-http demo are served without TLS and their Origin must still pass the
 * provider's CSRF check.
 */
export const tenantOriginSchemes = (baseDomain: string): readonly string[] =>
  baseDomain === 'localhost' ? ['https', 'http'] : ['https'];

/** Google is wired only when BOTH keys are present (FR-26), else it stays dormant. */
export const selectGoogleSettings = (env: Env): GoogleSettings | undefined =>
  env.SIGN_IN_POLICY === 'open' && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
    : undefined;

const SIGN_IN_EVENT_LEVEL = {
  'auth.upstream.signed_in': 'info',
  'auth.upstream.denied': 'warn',
  'auth.upstream.failed': 'warn',
  'auth.upstream.client_rejected': 'error',
} as const satisfies Record<TogetherSignInEvent['event'], string>;

export const writeSignInEvent = (event: TogetherSignInEvent): void => {
  process.stderr.write(`${JSON.stringify({ level: SIGN_IN_EVENT_LEVEL[event.event], ...event })}\n`);
};

export const selectTogetherSettings = (env: Env): TogetherSettings | undefined => {
  const block = readTogetherSettings(env);
  if (block === null) return undefined;
  return {
    upstream: createUpstreamOidc({
      issuer: block.issuer,
      clientId: block.clientId,
      clientSecret: block.clientSecret,
      redirectUri: togetherRedirectUri(env.APP_BASE_URL),
      insecureIssuerAllowed: block.insecureIssuerAllowed,
    }),
    owner: {
      issuer: block.issuer,
      subject: block.ownerSubject,
      userId: block.ownerUserId,
      requiredClaims: block.requiredClaims,
    },
    report: writeSignInEvent,
  };
};

export interface SignInConfig {
  policy: Env['SIGN_IN_POLICY'];
  together: boolean;
}

export const selectSignInConfig = (env: Env): SignInConfig => ({
  policy: env.SIGN_IN_POLICY,
  together: readTogetherSettings(env) !== null,
});

export const createDeps = (env: Env, overrides: { db?: Db; email?: EmailPort; peers?: TailnetPeerLookup; health?: HealthPort } = {}): AppDeps => {
  const tailscale = readTailscaleSettings(env);
  const db = overrides.db ?? createDb(env.DB_DRIVER, env.DATABASE_URL);
  const tenantDomains = createTenantDomainRepository(db);
  const domainPort = selectDomainPort(env);
  const email = overrides.email ?? selectEmailPort(env);
  const google = tailscale ? undefined : selectGoogleSettings(env);
  const together = selectTogetherSettings(env);

  const schemes = tenantOriginSchemes(env.APP_BASE_DOMAIN);
  const baseTrustedOrigins = [
    env.APP_BASE_URL,
    // The deployment's own origin: previews and staging serve the SPA from
    // their generated Vercel URL, so auth POSTs arrive with that Origin.
    ...(env.VERCEL_URL ? [`https://${env.VERCEL_URL}`] : []),
    ...(env.VERCEL_BRANCH_URL ? [`https://${env.VERCEL_BRANCH_URL}`] : []),
    ...schemes.flatMap((scheme) => [
      `${scheme}://*.${env.APP_BASE_DOMAIN}`,
      // Wildcard entries don't match origins carrying an explicit port.
      `${scheme}://*.${env.APP_BASE_DOMAIN}:${env.PORT}`,
    ]),
  ];

  const ids = createUuidV7Generator();
  const workspaces = createWorkspaceRepository(db);
  const clock = { nowIso: () => new Date().toISOString() };
  const ensureWorkspace = async (user: { id: string; name: string; email: string }) => {
    const result = await provisionWorkspace(user, { workspaces, ids, clock, baseDomain: env.APP_BASE_DOMAIN });
    if (!result.ok) throw new Error(result.error.message);
  };
  const auth = tailscale ? null : createAuth(db, {
    onUserCreated: ensureWorkspace,
    secret: env.BETTER_AUTH_SECRET,
    baseUrl: env.APP_BASE_URL,
    baseDomain: env.APP_BASE_DOMAIN,
    secureCookies: env.SECURE_COOKIES,
    rateLimitEnabled: env.AUTH_RATE_LIMIT,
    trustedProxies: env.AUTH_TRUSTED_PROXIES,
    email,
    ...(google ? { google } : {}),
    ...(together ? { together } : {}),
    signInPolicy: env.SIGN_IN_POLICY,
    sessionCookieScope: env.SESSION_COOKIE_SCOPE,
    trustedOrigins: async () => {
      const domains = await tenantDomains.listVerifiedDomains();
      return [
        ...baseTrustedOrigins,
        ...domains.flatMap((domain) => schemes.map((scheme) => `${scheme}://${domain.domain}`)),
      ];
    },
  });

  const jobQueue = createPostgresJobQueue(db);
  const maintenance = createMaintenanceRepository(db);
  const worker = {
    start: async (signal: AbortSignal, onError: (error: unknown) => void) => {
      await runJobWorker(jobQueue, (job) => runJob(job, { maintenance, jobs: jobQueue, clock }), { signal, onError, maintain: () => scheduleMaintenance({ jobs: jobQueue, clock }) });
    },
  };

  const apiTokens = createApiTokenRepository(db);
  const tokenKeys = tailscale || env.TOKEN_PEPPERS === undefined ? null : parseTokenPeppers(env.TOKEN_PEPPERS);
  const apiTokenSettings = tokenKeys === null ? null : { crypto: createApiTokenCrypto(env.TOKEN_ENV, tokenKeys), maxDays: env.TOKEN_MAX_DAYS };
  const sessionPort: AuthPort = auth ? createAuthPort(auth, ensureWorkspace) : { getAuthenticatedUser: async () => null };
  const oauth = createOAuthRepository(db);
  const oauthSettings = tokenKeys === null || env.OAUTH_SERVER === 'off'
    ? null
    : { issuer: new URL(env.APP_BASE_URL).origin, crypto: createOAuthCrypto(tokenKeys), refreshRetryGrace: env.OAUTH_REFRESH_RETRY_GRACE === 'on' };

  return {
    auth, workspaces, catalog: createProjectCatalog(db), trash: createTrashRepository(db), maintenance, jobs: jobQueue, worker,
    authPort: createApiTokenAuthPort(sessionPort, { apiTokens, apiTokenSettings, oauth, oauthSettings, clock }),
    apiTokens, apiTokenSettings, oauth, oauthSettings,
    oauthRateLimiter: env.AUTH_RATE_LIMIT ? createRateLimiter(db) : null,
    isTrustedProxy: trustedProxyMatcher(env.AUTH_TRUSTED_PROXIES),
    tailscaleOwner: tailscale ? {
      settings: tailscale,
      reader: createTailscaleOwnerReader(db),
      peers: tailscale.localApiSocket === null ? null : overrides.peers ?? createLocalApiPeerLookup(tailscale.localApiSocket),
    } : null,
    todos: createTodoRepository(db),
    tasks: createTaskRepository(db),
    comments: createCommentRepository(db),
    epics: createEpicRepository(db),
    portfolio: createPortfolioRepository(db),
    overview: createOverviewRepository(db),
    agentFeed: createAgentFeedRepository(db),
    workLogs: createWorkLogRepository(db),
    audit: createAuditRepository(db),
    changes: createChangeFeed(db),
    syncSnapshots: createSyncSnapshotReader(db),
    liveStream: env.VERCEL === undefined && !tailscale ? LIVE_STREAM_DEFAULTS : null,
    cards: createCardRepository(db),
    members: createMemberRepository(db),
    staff: createStaffRepository(db),
    users: createUserDirectory(db),
    tenantDomains,
    domainPort,
    email,
    googleEnabled: google !== undefined,
    signIn: selectSignInConfig(env),
    domainTarget: {
      cname: env.SELF_HOST_TARGET_CNAME ?? null,
      ip: env.SELF_HOST_TARGET_IP ?? null,
    },
    tenants: createTenantRepository(db),
    tenantAccess: createTenantAccessReader(db),
    health: overrides.health ?? createHealthPort(db, env.DATABASE_MIGRATIONS_SCHEMA),
    backfills: createBackfillRepository(db),
    backfillSecret: env.INTERNAL_BACKFILL_SECRET ?? null,
    ids, clock,
    baseDomain: env.APP_BASE_DOMAIN,
    publicProtocol: new URL(env.APP_BASE_URL).protocol,
    tenantCreationMode: tailscale ? 'closed' : env.TENANT_CREATION,
    commitSha: env.APP_COMMIT_SHA ?? 'unknown',
  };
};

export interface NodeRuntime {
  deps: AppDeps;
  closeDb: () => Promise<void>;
}

export const createNodeRuntime = (env: Env): NodeRuntime => {
  const handle = createDbHandle(env.DB_DRIVER, env.DATABASE_URL);
  const health = handle.health?.(env.DATABASE_MIGRATIONS_SCHEMA);
  return { deps: createDeps(env, { db: handle.db, ...(health === undefined ? {} : { health }) }), closeDb: handle.close };
};
