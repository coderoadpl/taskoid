import { checkProjectScopedOverview, formatBrief, runBrief, sanitizeUntrustedText } from './brief.js';
import { taskCliUpdate } from './task-input.js';
import { editCommentSchema, newCommentSchema, newLabelSchema, labelUpdateSchema } from '@taskoid/domain';
import { tasksFilterSchema, trashQuerySchema, taskBulkEnvelopeSchema, epicCreateInputSchema, epicUpdateInputSchema, epicListQuerySchema, epicCloseInputSchema, quickAddInputSchema, type EpicWire, type QuickAddPreview } from '@taskoid/contract';
import { t3HostMappingPutInputSchema, workLogIdSchema, workLogEventInputSchema, workLogLinkTaskInputSchema, workLogLinkThreadInputSchema, workLogsQuerySchema, workLogUpdateInputSchema, workLogUpsertInputSchema, type WorkLogWire } from '@taskoid/contract';
import { agentFeedQuerySchema, overviewQuerySchema, portfolioQuerySchema, type AgentFeedItem, type Overview, type Portfolio } from '@taskoid/contract';
import { projectsListQuerySchema, projectChildrenQuerySchema, projectCreateInputSchema, projectUpdateInputSchema, statusCreateInputSchema, statusUpdateInputSchema, statusDeleteInputSchema, sectionCreateInputSchema, sectionUpdateInputSchema } from '@taskoid/contract';
import { captureAntigravitySession, captureT3Thread, parseT3ThreadUrl, workspaceUpdateSchema } from '@taskoid/domain';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';
import { homedir, hostname } from 'node:os';
import { Command, Option } from 'commander';
import { z } from 'zod';

import { createCliAuthAdapter, followMagicLink } from '@taskoid/auth-client';
import type { AuthClientPort } from '@taskoid/client';
import { collectPages, createApiClient, type ApiClient } from '@taskoid/client';
import {
  idempotencyKeySchema, pageQueryInputSchema, tailscaleWriteAttributionSchema,
  auditQuerySchema,
  TENANT_HEADER,
  EXIT_CODE_BY_ERROR_CODE,
  cardCreateInputSchema,
  cardMoveInputSchema,
  memberEnsureInputSchema,
  memberRemoveInputSchema,
  memberUpdateInputSchema,
  staffGrantInputSchema,
  staffRevokeInputSchema,
  tenantCreateInputSchema,
  todoCreateInputSchema,
  apiTokenIdSchema,
  taskCreateInputSchema, taskIntentInputSchema, ifMatchSchema, taskIdSchema, taskRelationIdSchema, type TaskRelationCreateInput, type TaskRelationWriteResult,
} from '@taskoid/contract';
import {
  boardIdSchema,
  appError,
  canonicalSlugSchema,
  domainAddInputSchema,
  err,
  internal,
  looksLikeApiToken,
  normalizeSlug,
  notFound,
  ok,
  todoistProjectMapSchema,
  unauthorized,
  unavailable,
  validation,
  type AppError,
  type BoardId,
  type Result,
  type TodoistProjectMap,
} from '@taskoid/domain';

import {
  apiOrigin,
  cliAuthModeSchema,
  configLockFile,
  loadConfig,
  readConfigQuietly,
  resolveCliConfig,
  saveConfig,
  updateOriginProfile,
  type CliConfig,
  type CliOriginSource,
  type CliProfile,
  type ResolvedCliConfig,
} from './config.js';
import { hostHeaders } from './host-label.js';
import { collectStatus, doctorLines, doctorResult, runDoctor, statusLines, type AuthMode, type TokenExpiry } from './diagnostics.js';
import { runHookInvocation } from './hook-entry.js';
import { flushHookQueue } from './hook.js';
import { digestSchema, inspectOutbox, outboxLine } from './hook-inventory.js';
import { defaultOutboxDir } from './hook-outbox.js';
import { HOOK_DEFAULT_BUDGET_MS, HOOK_INNER_ENV, superviseHookInvocation, type HookInvocation } from './hook-supervisor.js';
import { describeOpen, localTrustedRoots, realDirectory, runOpen, type OpenExecutor } from './open-action.js';
import { emit, type OutputMode } from './output.js';
import { defaultCodexHome, initCodex, initCodexLines } from './init-codex.js';
import { isDirectory, resolveRepoConfig, TASKOID_JSON, type RepoResolution } from './repo-config.js';
import { commandSchema, listCommandSchemas } from './schema-command.js';
import { renderTodoistImport, runTodoistImport, todoistImportOptionsSchema } from './todoist-import.js';
import { fileTodoistImportReceipts, todoistReceiptFile } from './todoist-import-receipts.js';
import { migrateTodoistJson, type MigrationReport } from './todoist-json-migration.js';
import { CLI_VERSION } from './version.js';
import { runWrap } from './wrap.js';
import { BROKER_BRIEF_TIMEOUT_MS, BROKER_PROBE_TIMEOUT_MS, createZtabFetch, NO_TRANSPORT, resolveTransport, TRANSPORT_ENV, transportSettingSchema } from './ztab-transport.js';
import { ISSUED_TOKEN_WARNING, readApiTokenSecret, tokenCreateInput, tokenCreateOptionsSchema, type TokenCreateOptions, tokenListLines, tokenProjectRefs, tokenRevokeArgsSchema, tokenRotateInput, tokenRotateOptionsSchema } from './api-token-cli.js';
import { FileLockTimeoutError, withFileLock, type OAuthCredentialStore, type OAuthCredentials } from './oauth-credentials.js';
import { OAUTH_CLIENT_ID } from './oauth-credentials.js';
import { authorizeOnDevice, sleep, type DeviceLoginDeps } from './oauth-device.js';
import { authorizeInBrowser, grantCredentials, launchBrowser, runOAuthLogin, type OAuthGrant } from './oauth-login.js';
import { bearerFetch, createOAuthSession, oauthFetch, revokeOAuthCredentials, revokeOAuthToken, type OAuthSession } from './oauth-session.js';
import { selfIssueInput, selfIssueToken, type SelfIssuedToken } from './pat-bootstrap.js';
import { createMcpApi, createMcpServer, findRepoConfig, resilientFetch, runStdio, type McpApi, type RepoFs } from '@taskoid/mcp';

export const program = new Command('taskoid')
  .description('Reference client for the taskoid API — the agent feedback loop')
  .option('--json', 'machine-readable JSON output: exactly one envelope on stdout', false)
  .option('--origin <url>', 'API origin for this invocation (overrides env and config)')
  .addOption(new Option('--api-url <url>', 'alias of --origin').hideHelp())
  .option('--workspace <slug>', 'workspace slug for this invocation (overrides env and config)')
  .addOption(new Option('--tenant <slug>', 'alias of --workspace').hideHelp())
  .option('--dry-run', 'preview a write: validate and plan it without applying', false)
  .option('--idempotency-key <key>', 'retry a v1 write with this key')
  .option('--actor <kind>', 'actor kind for Tailscale writes (overrides TASKOID_ACTOR)')
  .option('--session <id>', 'audit session for Tailscale writes (overrides TASKOID_SESSION)')
  .option('--quiet', 'print nothing on success (human output only; --json still prints)', false)
  .version(CLI_VERSION, '-V, --version', 'print the CLI version');

// Own Commander's parse failures (unknown command, missing option/argument, bad
// option) instead of letting it process.exit(1) with plain-text stderr: throw so
// the catch around parseAsync can emit exactly one `validation` envelope with the
// taxonomy exit code, and swallow the default stderr so nothing prints twice.
// Set before any subcommand exists so every command inherits it (Commander copies
// _exitCallback / _outputConfiguration into subcommands at registration).
program.exitOverride().configureOutput({ writeErr: () => {} });

interface CliCtx {
  config: CliConfig;
  api: ApiClient;
  apiFor: (key: string, tenantOverride?: string | null) => ApiClient;
  idempotencyKey: string;
  /** A no-session client for the public surface: carries neither token nor tenant. */
  publicApi: ApiClient;
  auth: AuthClientPort;
  apiUrl: string;
  origin: string;
  originSource: CliOriginSource;
  profile: CliProfile;
  /** `ztab:<pool>/<secret>` when a broker sends the requests and holds the token. */
  transport: string | null;
  oauth: OAuthSession | null;
  /** The session token the server sent in place of the one this command used, if it did. */
  rotatedToken: () => string | null;
  tenant: string | null;
  output: OutputMode;
  dryRun: boolean;
}

// Auth args have no shared contract schema (the auth flow goes through Better
// Auth, not the API routes), so the CLI carries its own boundary schemas.
// Format/policy stays the server's job; the CLI only refuses empty input.
const registerArgsSchema = z.object({
  name: z.string().trim().min(1),
  email: z.string().trim().min(1),
  password: z.string().min(1),
});
const loginArgsSchema = z.object({
  email: z.string().trim().min(1),
  password: z.string().min(1),
});
const changePasswordArgsSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(1),
  signOutOtherSessions: z.boolean(),
});
const magicLinkArgsSchema = z.object({ email: z.string().trim().min(1) });
const passwordResetArgsSchema = z.object({ email: z.string().trim().min(1) });
const tenantSwitchArgsSchema = z.object({ slug: canonicalSlugSchema });

// Only the winning origin/workspace source is validated, so a bad value that a
// higher-precedence source overrides never fails a command.
const globalOptionsSchema = z.object({
  json: z.boolean(),
  quiet: z.boolean(),
  dryRun: z.boolean(),
  idempotencyKey: idempotencyKeySchema.optional(),
  origin: z.string().optional(),
  apiUrl: z.string().optional(),
  workspace: z.string().optional(),
  tenant: z.string().optional(),
  actor: z.string().optional(),
  session: z.string().optional(),
});
const originUseArgsSchema = z.object({
  url: z.url('origin URL must be a valid URL'),
  authMode: cliAuthModeSchema.optional(),
  transport: transportSettingSchema.optional(),
});

/**
 * Thrown by cliCtx after it has already emitted a `validation` envelope for a
 * bad global option, so the top-level catch stays silent (no second envelope).
 */
export class CliBail extends Error {}

/**
 * Parse Commander-collected args/options through a domain/contract schema at
 * the CLI boundary (architecture: zod-parse every boundary). On failure it
 * emits one `validation` envelope (exit 2) and returns undefined so the action
 * bails without ever calling the API.
 */
const parseArgs = <T>(schema: z.ZodType<T>, value: unknown, output: OutputMode | boolean): T | undefined => {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  emit(err(validation('Invalid CLI arguments', result.error.flatten())), output, () => '');
  return undefined;
};

interface Setting {
  name: string;
  value: string;
  source: 'flag' | 'env';
}

const winningSetting = (candidates: readonly (readonly [string, string | undefined, 'flag' | 'env'])[]): Setting | undefined => {
  for (const [name, value, source] of candidates) if (value !== undefined) return { name, value, source };
  return undefined;
};
interface LocationFlags { origin?: string | undefined; apiUrl?: string | undefined; workspace?: string | undefined; tenant?: string | undefined }
const originSettingOf = (flags: LocationFlags, env: NodeJS.ProcessEnv) => winningSetting([
  ['--origin', flags.origin, 'flag'], ['--api-url', flags.apiUrl, 'flag'],
  ['TASKOID_ORIGIN', env['TASKOID_ORIGIN'], 'env'], ['TASKOID_API_URL', env['TASKOID_API_URL'], 'env'],
]);
const workspaceSettingOf = (flags: LocationFlags, env: NodeJS.ProcessEnv) => winningSetting([
  ['--workspace', flags.workspace, 'flag'], ['--tenant', flags.tenant, 'flag'],
  ['TASKOID_WORKSPACE', env['TASKOID_WORKSPACE'], 'env'], ['TASKOID_TENANT', env['TASKOID_TENANT'], 'env'],
]);

// The HTTP client appends `/api/...` to the base URL, so a trailing slash would become `//api/...`.
const originSettingSchema = z.url().transform((url) => url.replace(/\/+$/, ''));

type SettingResult<T> = { ok: true; value: T | undefined } | { ok: false; field: string; messages: string[] };

const parseSetting = <T>(schema: z.ZodType<T, string>, setting: Setting | undefined): SettingResult<T> => {
  if (setting === undefined) return { ok: true, value: undefined };
  const result = schema.safeParse(setting.value);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, field: setting.name, messages: result.error.issues.map((issue) => issue.message) };
};

const settingsError = (results: SettingResult<unknown>[]): AppError => validation('Invalid CLI arguments', {
  formErrors: [], fieldErrors: Object.fromEntries(results.flatMap((result) => result.ok ? [] : [[result.field, result.messages]])),
});

const bail = (error: AppError, output: OutputMode): never => {
  emit(err(error), output, () => '');
  throw new CliBail();
};

type GlobalOptions = z.output<typeof globalOptionsSchema>;

const tailscaleAttribution = (globals: GlobalOptions, env: NodeJS.ProcessEnv, host?: string) => {
  const actor = parseSetting(tailscaleWriteAttributionSchema.shape.actor, winningSetting([
    ['--actor', globals.actor, 'flag'], ['TASKOID_ACTOR', env['TASKOID_ACTOR'], 'env'],
  ]));
  const session = parseSetting(tailscaleWriteAttributionSchema.shape.session, winningSetting([
    ['--session', globals.session, 'flag'], ['TASKOID_SESSION', env['TASKOID_SESSION'], 'env'],
  ]));
  if (!actor.ok || !session.ok) return err(settingsError([actor, session]));
  return ok({
    ...(actor.value === undefined ? {} : { actor: actor.value }),
    ...(session.value === undefined ? {} : { session: session.value }),
    ...(host === undefined ? {} : { host }),
  });
};

const tailscaleWriteAttribution = (globals: GlobalOptions, env: NodeJS.ProcessEnv, output: OutputMode, host?: string) => {
  const attribution = tailscaleAttribution(globals, env, host);
  return attribution.ok ? attribution.value : bail(attribution.error, output);
};

const resolveSettings = (config: CliConfig, globals: GlobalOptions, env: NodeJS.ProcessEnv, cwd: string) => {
  const originSetting = originSettingOf(globals, env);
  const workspaceSetting = workspaceSettingOf(globals, env);
  const originResult = parseSetting(originSettingSchema, originSetting);
  const workspaceResult = parseSetting(canonicalSlugSchema, workspaceSetting);
  if (!originResult.ok || !workspaceResult.ok) return err(settingsError([originResult, workspaceResult]));
  const apiUrl = originResult.value;
  const workspaceSlug = workspaceResult.value;
  return ok(resolveCliConfig({
    config,
    cwd,
    env: {
      ...(originSetting?.source === 'env' && apiUrl !== undefined ? { TASKOID_API_URL: apiUrl } : {}),
      ...(workspaceSetting?.source === 'env' && workspaceSlug !== undefined ? { TASKOID_TENANT: workspaceSlug } : {}),
    },
    ...(originSetting?.source === 'flag' && apiUrl !== undefined ? { apiUrl } : {}),
    ...(workspaceSetting?.source === 'flag' && workspaceSlug !== undefined ? { tenant: workspaceSlug } : {}),
  }));
};

const oauthStore = (origin: string): OAuthCredentialStore => ({
  read: () => loadConfig({ persistMigration: false }).profiles[origin]?.oauth ?? null,
  write: (oauth) => {
    saveConfig(updateOriginProfile(loadConfig({ persistMigration: false }), origin, oauth === null ? { oauth: null, token: null } : { oauth }, false));
  },
  withLock: (work, options) => withFileLock(configLockFile(), work, options),
});

const oauthSessionFor = (
  profile: CliProfile,
  origin: string,
  inner: typeof fetch,
  onInflight?: (done: Promise<void>) => void,
): OAuthSession | null => {
  const initial = profile.authMode === 'tailscale-single-owner' ? null : profile.oauth ?? null;
  return initial === null
    ? null
    : createOAuthSession({
      initial,
      store: oauthStore(origin),
      fetchImpl: inner,
      ...(onInflight === undefined ? {} : { onInflight }),
    });
};

const globalFetch: typeof fetch = (input, init) => fetch(input, init);

const BROKER_NO_CREDENTIALS = 'Requests go through ztab, which holds the API token, so sign-in, account and token-issuing commands do not work on this machine; nothing was sent';

/**
 * The Taskoid checkout selects the local dev server on its own. With a broker in
 * use that would turn brokered requests into direct ones, so the caller has to
 * name the origin instead.
 */
const transportOf = (
  { origin, originSource, profile }: ResolvedCliConfig, config: CliConfig, env: NodeJS.ProcessEnv,
): Result<string | null, AppError> => {
  const transport = resolveTransport(profile, env);
  const active = config.profiles[config.currentOrigin]?.transport;
  if (!transport.ok || transport.value !== null || originSource !== 'repo' || active === undefined || env[TRANSPORT_ENV] !== undefined) return transport;
  return err(validation(
    `This is the Taskoid checkout, where the CLI selects ${origin} and would connect directly, but the active origin ${config.currentOrigin} goes through ztab; nothing was sent. `
    + `Pass --origin ${config.currentOrigin} to use the broker or --origin ${origin} to use the local server (or set TASKOID_ORIGIN)`,
  ));
};

const cliCtx = (requireBetterAuth = false, migrateConfig = true, sendsRequests = true): CliCtx => {
  const config = loadConfig({ persistMigration: migrateConfig });
  const rawGlobals = program.opts<{ json: boolean }>();
  const globals = parseArgs(globalOptionsSchema, rawGlobals, rawGlobals.json);
  if (globals === undefined) throw new CliBail();
  const output = { json: globals.json, quiet: globals.quiet };
  const env = process.env;
  const settings = resolveSettings(config, globals, env, process.cwd());
  const resolved = settings.ok ? settings.value : bail(settings.error, output);
  const { origin, originSource, profile, tenant } = resolved;
  const native = profile.authMode === 'tailscale-single-owner';
  if (native && requireBetterAuth) {
    emit(err(validation('Tailscale single-owner profiles use Tailscale Serve instead of Taskoid login')), output, () => '');
    throw new CliBail();
  }
  const transportSetting = sendsRequests ? transportOf(resolved, config, env) : resolveTransport(profile, env);
  const transport = transportSetting.ok ? transportSetting.value : bail(transportSetting.error, output);
  if (transport !== null && requireBetterAuth) bail(validation(BROKER_NO_CREDENTIALS), output);
  const brokerFetch = transport === null ? null : createZtabFetch(transport);
  const idempotencyKey = globals.idempotencyKey ?? randomUUID();
  const host = hostHeaders(hostname());
  const attribution = native ? { writeAttribution: tailscaleWriteAttribution(globals, env, output, host['Taskoid-Host']) } : {};
  const oauth = brokerFetch === null ? oauthSessionFor(profile, origin, globalFetch) : null;
  const token = native || brokerFetch !== null ? null : profile.token;
  const fetchImpl = brokerFetch ?? (oauth === null ? null : oauthFetch(oauth, globalFetch));
  const apiFor = (key: string, tenantOverride?: string | null) => {
    const activeTenant = tenantOverride ?? tenant;
    return createApiClient({
      baseUrl: resolved.apiUrl,
      ...attribution,
      ...(fetchImpl === null ? {} : { fetchImpl }),
      headers: () => ({
        'Idempotency-Key': key, 'Taskoid-Source': 'cli', ...(native ? {} : host),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(activeTenant ? { [TENANT_HEADER]: activeTenant } : {}),
      }),
    });
  };
  const api = apiFor(idempotencyKey);
  let rotatedToken: string | null = null;
  const auth = createCliAuthAdapter(
    resolved.apiUrl,
    (issued) => {
      rotatedToken = issued;
    },
    () => token,
  );
  const publicApi = createApiClient({ baseUrl: resolved.apiUrl, ...(brokerFetch === null ? {} : { fetchImpl: brokerFetch }), headers: () => ({}) });
  return {
    config,
    api,
    apiFor,
    idempotencyKey,
    publicApi,
    auth,
    apiUrl: resolved.apiUrl,
    origin,
    originSource,
    profile,
    transport,
    oauth,
    rotatedToken: () => rotatedToken,
    tenant,
    output,
    dryRun: globals.dryRun,
  };
};

const PREVIEWABLE_COMMANDS = new Set([
  'workspace update', 'audit revert', 'import todoist',
  'project create', 'project update', 'project archive', 'project unarchive', 'project delete', 'project restore',
  'status-set create', 'status-set update', 'status-set delete',
  'section create', 'section update', 'section archive', 'section delete',
  'task add', 'task update', 'task move', 'task complete', 'task reopen', 'task cancel', 'task delete', 'task restore', 'task bulk',
  'task comment add', 'comment edit', 'comment delete', 'comment restore',
  'label create', 'label update', 'label rename', 'label delete', 'label restore',
  'epic create', 'epic update', 'epic start', 'epic complete', 'epic cancel', 'epic reopen', 'epic delete', 'epic restore',
  'worklog upsert', 'worklog update', 'worklog link-task', 'worklog event', 'worklog route', 'worklog link-thread',
  't3 map-host', 't3 unmap-host',
  'migrate todoist-json', 'init codex',
]);

const commandPath = (command: Command): string =>
  command.parent === null || command.parent === program ? command.name() : `${commandPath(command.parent)} ${command.name()}`;

// --dry-run is a root option, so Commander accepts it after any subcommand; a
// command without a server preview must refuse it rather than apply the write.
program.hook('preAction', (_root, actionCommand) => {
  const { dryRun, json } = program.opts<{ dryRun: boolean; json: boolean }>();
  if (!dryRun || PREVIEWABLE_COMMANDS.has(commandPath(actionCommand))) return;
  emit(err(validation(`--dry-run is not supported by "${commandPath(actionCommand)}"; nothing was sent`)), json, () => '');
  throw new CliBail();
});

program.command('import').description('Import data from another tool').command('todoist')
  .description('Preview a Todoist API v1 import (the default) or explicitly commit it')
  .option('--fixture <path>', 'read an offline Todoist snapshot JSON file')
  .option('--token-file <path>', 'read an explicit Todoist token file and fetch the snapshot')
  .option('--commit', 'apply the import unless global --dry-run is set')
  .option('--propose-epics', 'include epic proposals for the imported projects')
  .option('--include-shared', 'also import projects shared with other Todoist users')
  .option('--completed-since <date>', 'import completed tasks finished on or after this date (YYYY-MM-DD, default 2008-01-01)')
  .option('--limit-concurrency <n>', 'concurrent Todoist comment reads (1–16, default 4)')
  .action(async (raw: unknown) => {
    const output = program.opts<OutputMode>();
    const options = parseArgs(todoistImportOptionsSchema, raw, output);
    if (!options) return;
    const ctx = cliCtx(false, false);
    const receipts = fileTodoistImportReceipts(todoistReceiptFile(ctx.origin, ctx.tenant));
    emit(await runTodoistImport({ ...options, dryRun: ctx.dryRun }, { apiFor: ctx.apiFor, fetchImpl: fetch, receipts }), ctx.output, renderTodoistImport);
  });

const reportConfigFailure = async <T>(work: () => Promise<Result<T, AppError>>, signal?: AbortSignal): Promise<Result<T, AppError>> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FileLockTimeoutError) return err(unavailable(error.message));
    if (signal?.aborted === true) return err(unauthorized('The command was cancelled; nothing was stored'));
    return err(internal(`Could not update ~/.config/taskoid/config.json: ${error instanceof Error ? error.message : String(error)}`));
  }
};

/**
 * The config this command read at its start may be old by now: `taskoid mcp`
 * rotates tokens and other commands edit other profiles. So each change is
 * computed from the file as it is under the lock.
 */
const updateStoredConfig = (change: (stored: CliConfig) => Result<CliConfig, AppError>, signal?: AbortSignal): Promise<Result<void, AppError>> =>
  reportConfigFailure(() => withFileLock(configLockFile(), () => {
    const changed = change(loadConfig({ persistMigration: false }));
    if (changed.ok) saveConfig(changed.value);
    return Promise.resolve(changed.ok ? ok(undefined) : changed);
  }, { signal }), signal);

/** A stored origin is selected already; selecting it again would undo a parallel `origin use`. */
const selectsOrigin = (ctx: CliCtx): boolean => ctx.originSource === 'flag' || ctx.originSource === 'env';

const saveActiveProfile = (ctx: CliCtx, patch: Partial<CliProfile>, signal?: AbortSignal): Promise<Result<void, AppError>> =>
  updateStoredConfig((stored) => {
    const replacesOAuth = typeof patch.token === 'string' && (stored.profiles[ctx.origin]?.oauth ?? null) !== null;
    return ok(updateOriginProfile(stored, ctx.origin, replacesOAuth ? { ...patch, oauth: null } : patch, selectsOrigin(ctx)));
  }, signal);

const newerSignInKept = (ctx: CliCtx): AppError =>
  appError('conflict', `Another taskoid process changed the stored sign-in for ${ctx.origin} meanwhile, so that newer sign-in was kept`);

const holdsCredential = (profile: CliProfile | undefined): boolean => (profile?.token ?? null) !== null || (profile?.oauth ?? null) !== null;

/** Changes the token only while the profile still holds the credential this command used; a newer sign-in stays. */
const replaceUsedToken = (ctx: CliCtx, token: string | null): Promise<Result<void, AppError>> =>
  updateStoredConfig((stored) => {
    const profile = stored.profiles[ctx.origin];
    const unchanged = (profile?.token ?? null) === ctx.profile.token
      && (profile?.oauth?.refreshToken ?? null) === (ctx.profile.oauth?.refreshToken ?? null);
    if (unchanged) return ok(updateOriginProfile(stored, ctx.origin, { token }, selectsOrigin(ctx)));
    return token === null && !holdsCredential(profile) ? ok(stored) : err(newerSignInKept(ctx));
  });

const oauthLoginOptionsSchema = z.object({
  oauth: z.boolean().optional(),
  browser: z.boolean(),
  scope: z.array(z.string()).optional(),
  device: z.boolean().optional(),
  timeout: z.coerce.number().int().min(10).max(3600).optional(),
});

const DEFAULT_BROWSER_TIMEOUT_SECONDS = 300;
const INTERRUPTED_EXIT_CODE = 130;

const withInterrupt = async (work: (signal: AbortSignal) => Promise<void>): Promise<void> => {
  const controller = new AbortController();
  const onInterrupt = (): void => {
    controller.abort();
  };
  process.once('SIGINT', onInterrupt);
  try {
    await work(controller.signal);
  } finally {
    process.removeListener('SIGINT', onInterrupt);
  }
  if (controller.signal.aborted) process.exitCode = INTERRUPTED_EXIT_CODE;
};

const notifyStderr = (line: string): void => {
  console.error(line);
};

const deviceDeps: DeviceLoginDeps = { fetchImpl: globalFetch, notify: notifyStderr, now: Date.now, sleep };

const revokeGrant = async (grant: OAuthGrant): Promise<void> => {
  const { revocationEndpoint, tokens, issuer } = grant;
  const clientId = OAUTH_CLIENT_ID;
  if (tokens.refresh_token !== undefined) await revokeOAuthToken(revocationEndpoint, { value: tokens.refresh_token, hint: 'refresh_token', clientId, issuer }, globalFetch);
  await revokeOAuthToken(revocationEndpoint, { value: tokens.access_token, hint: 'access_token', clientId, issuer }, globalFetch);
};

const splitScopes = (values: readonly string[] | undefined): string[] | undefined =>
  values?.flatMap((value) => value.split(/[\s,]+/)).filter((value) => value !== '');

const loginWithOAuth = async (ctx: CliCtx, options: z.output<typeof oauthLoginOptionsSchema>): Promise<boolean> => {
  const outcome = await runOAuthLogin(
    {
      apiUrl: ctx.apiUrl, explicit: options.oauth === true, scopes: splitScopes(options.scope), openBrowser: options.browser,
      timeoutMs: (options.timeout ?? DEFAULT_BROWSER_TIMEOUT_SECONDS) * 1000,
    },
    { fetchImpl: globalFetch, launch: launchBrowser, notify: notifyStderr },
  );
  if (!outcome.ok) {
    emit(outcome, ctx.output, () => '');
    return true;
  }
  if (outcome.value.kind === 'dormant') return false;
  const { credentials } = outcome.value;
  await withInterrupt((signal) => completeOAuthLogin(ctx, credentials, signal));
  return true;
};

const loginWithDevice = (ctx: CliCtx, options: z.output<typeof oauthLoginOptionsSchema>): Promise<void> => withInterrupt(async (signal) => {
  const grant = await authorizeOnDevice(
    { apiUrl: ctx.apiUrl, scopes: splitScopes(options.scope), timeoutMs: options.timeout === undefined ? undefined : options.timeout * 1000, signal },
    deviceDeps,
  );
  if (!grant.ok) {
    emit(grant, ctx.output, () => '');
    return;
  }
  const credentials = grantCredentials(grant.value, Date.now());
  if (!credentials.ok) {
    await revokeGrant(grant.value);
    emit(credentials, ctx.output, () => '');
    return;
  }
  await completeOAuthLogin(ctx, credentials.value, signal);
});

const signalledFetch = (signal: AbortSignal | undefined): typeof fetch => signal === undefined
  ? globalFetch
  : (input, init) => globalFetch(input, { ...init, signal });

const completeOAuthLogin = async (ctx: CliCtx, credentials: OAuthCredentials, signal?: AbortSignal): Promise<void> => {
  const api = createApiClient({
    baseUrl: ctx.apiUrl,
    fetchImpl: bearerFetch(credentials, signalledFetch(signal)),
    headers: () => ({ 'Taskoid-Source': 'cli', ...hostHeaders(hostname()) }),
  });
  const me = await api.me();
  if (signal?.aborted === true) {
    await revokeOAuthCredentials(credentials, globalFetch);
    emit(err(unauthorized('The sign-in was cancelled; nothing was stored')), ctx.output, () => '');
    return;
  }
  if (!me.ok) {
    await revokeOAuthCredentials(credentials, globalFetch);
    emit(me, ctx.output, () => '');
    return;
  }
  const saved = await saveActiveProfile(ctx, { token: null, tenant: me.value.tenant?.slug ?? null, oauth: credentials }, signal);
  if (!saved.ok) {
    await revokeOAuthCredentials(credentials, globalFetch);
    emit(saved, ctx.output, () => '');
    return;
  }
  emit(
    ok({ signedIn: true, method: 'oauth', email: me.value.email, workspace: me.value.tenant?.slug ?? null, scopes: credentials.scopes, expiresAt: credentials.expiresAt }),
    ctx.output,
    (value) => `signed in as ${value.email} with OAuth${value.workspace === null ? '' : ` @ ${value.workspace}`}; the access token renews automatically`,
  );
};

const oauthSummary = (credentials: OAuthCredentials) => ({
  clientId: credentials.clientId, issuer: credentials.issuer, scopes: credentials.scopes, expiresAt: credentials.expiresAt,
});

const loginWithApiToken = async (ctx: CliCtx, options: { token?: string | boolean; tokenFile?: string; tokenEnv?: string }): Promise<void> => {
  const read = readApiTokenSecret({
    token: options.token, tokenFile: options.tokenFile, tokenEnv: options.tokenEnv, env: process.env,
    stdin: { isTTY: process.stdin.isTTY, read: () => readFileSync(0, 'utf8') },
  });
  if (!read.ok) {
    emit(read, ctx.output, () => '');
    return;
  }
  const api = createApiClient({
    baseUrl: ctx.apiUrl,
    headers: () => ({ authorization: `Bearer ${read.value.secret}`, 'Taskoid-Source': 'cli', ...hostHeaders(hostname()) }),
  });
  const me = await api.me();
  if (!me.ok) {
    emit(me, ctx.output, () => '');
    return;
  }
  const saved = await saveActiveProfile(ctx, { token: read.value.secret, tenant: me.value.tenant?.slug ?? null });
  if (!saved.ok) {
    emit(saved, ctx.output, () => '');
    return;
  }
  emit(
    ok({ signedIn: true, email: me.value.email, workspace: me.value.tenant?.slug ?? null, tokenPrefix: read.value.prefix }),
    ctx.output,
    (value) => `signed in as ${value.email} with API token ${value.tokenPrefix}${value.workspace === null ? '' : ` @ ${value.workspace}`}`,
  );
};

program.command('version').description('This CLI build identity').action(() => {
  const ctx = cliCtx(false, true, false);
  emit(ok({ name: 'taskoid', version: CLI_VERSION }), ctx.output, (v) => `${v.name}/${v.version}`);
});

program.command('health').description('API and database status').action(async () => {
  const ctx = cliCtx();
  emit(
    await ctx.api.health(),
    ctx.output,
    (h) => `status=${h.status} db=${h.database} v${h.version} sha=${h.sha}`,
  );
});

program
  .command('register')
  .description('Create an account (and sign in)')
  .requiredOption('--name <name>')
  .requiredOption('--email <email>')
  .requiredOption('--password <password>')
  .action(async (options: { name: string; email: string; password: string }) => {
    const ctx = cliCtx(true);
    const input = parseArgs(registerArgsSchema, options, ctx.output);
    if (input === undefined) return;
    const result = await ctx.auth.signUp(input);
    if (result.ok && result.value.token) {
      const saved = await saveActiveProfile(ctx, { token: result.value.token });
      if (!saved.ok) {
        emit(err(appError(saved.error.code, `The account was created, but the sign-in was not stored; run \`taskoid login\`. ${saved.error.message}`)), ctx.output, () => '');
        return;
      }
    }
    emit(result, ctx.output, () => `registered and signed in as ${input.email}`);
  });

program
  .command('login')
  .description('Sign in through the browser (OAuth 2.1 with PKCE, when the server offers it), with email and password, or with an API token read from stdin, a file or an environment variable, and store the credential')
  .option('--email <email>')
  .option('--password <password>')
  .option('--token [-]', 'sign in with an API token piped on stdin; never pass the token itself as an argument')
  .option('--token-file <path>', 'read the API token from this file')
  .option('--token-env <name>', 'read the API token from this environment variable')
  .option('--oauth', 'sign in through the browser with OAuth 2.1 and PKCE (the default when the server offers it and no other credential is given)')
  .option('--no-browser', 'with OAuth: print the sign-in URL instead of opening a browser (SSH, headless)')
  .option('--scope <scope...>', 'with OAuth: request only these scopes (default: every scope the server offers)')
  .option('--device', 'with OAuth: approve the sign-in in a browser on another device by entering a short code (RFC 8628; headless, SSH)')
  .option('--timeout <seconds>', 'with OAuth: how long to wait for the sign-in (default 300 in a browser; the device code lifetime with --device)')
  .action(async (options: { email?: string; password?: string; token?: string | boolean; tokenFile?: string; tokenEnv?: string; oauth?: boolean; device?: boolean; browser: boolean; scope?: string[]; timeout?: string }) => {
    const ctx = cliCtx(true);
    const usesToken = options.token !== undefined || options.tokenFile !== undefined || options.tokenEnv !== undefined;
    const usesPassword = options.email !== undefined || options.password !== undefined;
    if (options.device === true) {
      if (usesToken || usesPassword) {
        emit(err(validation('Use --device on its own, without an API token or --email/--password')), ctx.output, () => '');
        return;
      }
      const deviceOptions = parseArgs(oauthLoginOptionsSchema, { oauth: true, device: true, browser: options.browser, scope: options.scope, timeout: options.timeout }, ctx.output);
      if (deviceOptions !== undefined) await loginWithDevice(ctx, deviceOptions);
      return;
    }
    if (options.oauth === true && (usesToken || usesPassword)) {
      emit(err(validation('Use --oauth on its own, without an API token or --email/--password')), ctx.output, () => '');
      return;
    }
    if (usesToken) {
      if (usesPassword) {
        emit(err(validation('Use either an API token or --email/--password, not both')), ctx.output, () => '');
        return;
      }
      await loginWithApiToken(ctx, options);
      return;
    }
    if (!usesPassword) {
      const oauthOptions = parseArgs(oauthLoginOptionsSchema, { oauth: options.oauth, browser: options.browser, scope: options.scope, timeout: options.timeout }, ctx.output);
      if (oauthOptions === undefined || await loginWithOAuth(ctx, oauthOptions)) return;
    }
    const input = parseArgs(loginArgsSchema, options, ctx.output);
    if (input === undefined) return;
    const result = await ctx.auth.signIn(input);
    if (result.ok) {
      if (!result.value.token) {
        emit(err(internal('Server did not return a session token')), ctx.output, () => '');
        return;
      }
      const saved = await saveActiveProfile(ctx, { token: result.value.token });
      if (!saved.ok) {
        emit(saved, ctx.output, () => '');
        return;
      }
    }
    emit(result, ctx.output, () => `signed in as ${input.email}`);
  });

program
  .command('login-link')
  .description(
    'Passwordless magic-link sign-in (US-026). Without --link it requests a link ' +
      '(read it from your inbox; in dev/CI the local Mailpit captures it — UI/API at ' +
      'the SMTP capture, no in-app route). With --link <url> it follows that link and ' +
      'establishes the session.',
  )
  .requiredOption('--email <email>')
  .option('--link <url>', 'follow a magic link (copied from Mailpit/inbox) and sign in with it')
  .action(async (options: { email: string; link?: string }) => {
    const ctx = cliCtx(true);
    const input = parseArgs(magicLinkArgsSchema, { email: options.email }, ctx.output);
    if (input === undefined) return;

    if (options.link === undefined) {
      const requested = await ctx.auth.requestMagicLink({ email: input.email, callbackURL: ctx.apiUrl });
      emit(
        requested.ok ? ok({ requested: true, email: input.email }) : requested,
        ctx.output,
        () => `magic link requested for ${input.email} — open it from your inbox (dev/CI: Mailpit)`,
      );
      return;
    }

    const followed = await followMagicLink(options.link);
    if (!followed.ok) {
      emit(followed, ctx.output, () => '');
      return;
    }
    if (!followed.value.token) {
      emit(err(internal('Magic link did not yield a session token')), ctx.output, () => '');
      return;
    }
    const saved = await saveActiveProfile(ctx, { token: followed.value.token });
    if (!saved.ok) {
      emit(saved, ctx.output, () => '');
      return;
    }
    emit(ok({ signedIn: true, email: input.email }), ctx.output, () => `signed in as ${input.email} via magic link`);
  });

const account = program.command('account').description('Manage the signed-in account');

account
  .command('change-password')
  .description('Change the account password')
  .requiredOption('--current-password <password>')
  .requiredOption('--new-password <password>')
  .option('--sign-out-other-sessions', 'invalidate every other active session', false)
  .action(async (options: { currentPassword: string; newPassword: string; signOutOtherSessions: boolean }) => {
    const ctx = cliCtx(true);
    const input = parseArgs(changePasswordArgsSchema, options, ctx.output);
    if (input === undefined) return;
    const result = await ctx.auth.changePassword({
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
      revokeOtherSessions: input.signOutOtherSessions,
    });
    const rotated = ctx.rotatedToken();
    if (result.ok && rotated !== null) {
      const saved = await replaceUsedToken(ctx, rotated);
      if (!saved.ok && saved.error.code !== 'conflict') {
        emit(err(appError(saved.error.code, `The password was changed, but the new session was not stored; run \`taskoid login\` with the new password. ${saved.error.message}`)), ctx.output, () => '');
        return;
      }
    }
    emit(
      result.ok
        ? ok({ changed: true, revokedOtherSessions: input.signOutOtherSessions })
        : result,
      ctx.output,
      () =>
        input.signOutOtherSessions
          ? 'password changed; other sessions signed out'
          : 'password changed',
    );
  });

account
  .command('request-password-reset')
  .description(
    'Email a password-reset link. The answer is identical whether or not the address has ' +
      'an account, so this can never be used to probe for one. Completing the reset needs ' +
      'the token that only the emailed link carries, and that link opens the web app at ' +
      '/reset-password — the CLI covers the request half only.',
  )
  .requiredOption('--email <email>')
  .action(async (options: { email: string }) => {
    const ctx = cliCtx(true);
    const input = parseArgs(passwordResetArgsSchema, options, ctx.output);
    if (input === undefined) return;
    const result = await ctx.auth.requestPasswordReset({
      email: input.email,
      redirectTo: new URL('/reset-password', ctx.apiUrl).toString(),
    });
    emit(
      result.ok ? ok({ requested: true, email: input.email }) : result,
      ctx.output,
      () =>
        `password-reset link requested for ${input.email} — if that account exists, open the link from your inbox (dev/CI: Mailpit)`,
    );
  });

program.command('logout').description('Drop the stored session, OAuth sign-in or API token').action(async () => {
  const ctx = cliCtx(true);
  const oauthSession = ctx.oauth;
  if (oauthSession !== null && oauthSession.credentials() !== null) {
    const signedOut = await reportConfigFailure(async () => {
      const revoked = await oauthSession.signOut();
      return holdsCredential(loadConfig({ persistMigration: false }).profiles[ctx.origin])
        ? err(newerSignInKept(ctx))
        : ok({ loggedOut: true, revoked });
    });
    emit(signedOut, ctx.output, (data) => data.revoked
      ? 'signed out; the OAuth sign-in was revoked on the server'
      : 'signed out locally; the server did not confirm the OAuth revocation, so the grant lapses when its refresh token expires');
    return;
  }
  if (ctx.profile.token !== null && looksLikeApiToken(ctx.profile.token)) {
    const cleared = await replaceUsedToken(ctx, null);
    emit(cleared.ok ? ok({ loggedOut: true }) : cleared, ctx.output, () => 'signed out; the API token itself stays valid until you revoke it with `taskoid token revoke`');
    return;
  }
  // Revoke the session server-side FIRST (the CLI is bearer-authenticated, so a
  // local-only clear leaves the session valid), then drop the stored token.
  const signedOut = await ctx.auth.signOut();
  const cleared = await replaceUsedToken(ctx, null);
  if (!cleared.ok) {
    emit(cleared, ctx.output, () => '');
    return;
  }
  emit(signedOut.ok ? ok({ loggedOut: true }) : signedOut, ctx.output, () => 'signed out');
});

const apiTokens = program.command('token').description('Personal and agent API tokens (a signed-in session manages them; a token cannot)');

apiTokens.command('list').description('List API tokens: prefix, scopes, project access, expiry, last use and status; never a secret').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listTokens(), ctx.output, (data) => tokenListLines(data.items, new Date()));
});

const issuingCtx = (): CliCtx => {
  const ctx = cliCtx();
  return ctx.transport === null ? ctx : bail(validation(BROKER_NO_CREDENTIALS), ctx.output);
};

const emitIssued = <T extends SelfIssuedToken>(ctx: CliCtx, result: Result<T, AppError>): void => {
  emit(result, { json: ctx.output.json, quiet: false }, (issued) => issued.secret);
  if (result.ok && !ctx.output.json) console.error(`${result.value.token.id} ${result.value.token.displayPrefix}: ${ISSUED_TOKEN_WARNING}`);
};

const selfIssueFlagsSchema = z.object({
  selfIssue: z.boolean().optional(),
  device: z.boolean().optional(),
  save: z.boolean().optional(),
  browser: z.boolean(),
  timeout: z.coerce.number().int().min(10).max(3600).optional(),
  agentKind: z.string().optional(),
  agentHost: z.string().optional(),
});
type SelfIssueFlags = z.output<typeof selfIssueFlagsSchema>;

const selfIssueFlagProblem = (flags: SelfIssueFlags): string | null => {
  if (flags.selfIssue === true) {
    return flags.agentKind === undefined && flags.agentHost === undefined ? null : '--self-issue mints a personal token; mint agent tokens from a signed-in session without --self-issue';
  }
  const onlyWithSelfIssue = flags.device === true || flags.save === true || !flags.browser || flags.timeout !== undefined;
  return onlyWithSelfIssue ? '--device, --save, --no-browser and --timeout only apply together with --self-issue' : null;
};

const signInForTokenIssue = (ctx: CliCtx, scopes: readonly string[], flags: SelfIssueFlags, signal: AbortSignal): Promise<Result<OAuthGrant | null, AppError>> => flags.device === true
  ? authorizeOnDevice({ apiUrl: ctx.apiUrl, scopes, patIssue: true, timeoutMs: flags.timeout === undefined ? undefined : flags.timeout * 1000, signal }, deviceDeps)
  : authorizeInBrowser(
    { apiUrl: ctx.apiUrl, explicit: true, scopes, patIssue: true, openBrowser: flags.browser, timeoutMs: (flags.timeout ?? DEFAULT_BROWSER_TIMEOUT_SECONDS) * 1000, signal },
    { fetchImpl: globalFetch, launch: launchBrowser, notify: notifyStderr },
  );

const savedWorkspace = async (ctx: CliCtx, secret: string): Promise<string | null> => {
  const api = createApiClient({ baseUrl: ctx.apiUrl, headers: () => ({ authorization: `Bearer ${secret}`, 'Taskoid-Source': 'cli', ...hostHeaders(hostname()) }) });
  const me = await api.me();
  return me.ok ? me.value.tenant?.slug ?? null : null;
};

const createTokenFromSignIn = (ctx: CliCtx, options: TokenCreateOptions, projectIds: readonly string[], flags: SelfIssueFlags): Promise<void> => withInterrupt(async (signal) => {
  const input = selfIssueInput(options, projectIds);
  if (!input.ok) { emit(input, ctx.output, () => ''); return; }
  const grant = await signInForTokenIssue(ctx, input.value.scopes ?? [], flags, signal);
  if (!grant.ok) { emit(grant, ctx.output, () => ''); return; }
  if (grant.value === null) { emit(err(notFound(`${ctx.apiUrl} does not offer OAuth sign-in`)), ctx.output, () => ''); return; }
  if (signal.aborted) {
    await revokeGrant(grant.value);
    emit(err(unauthorized('The sign-in was cancelled; no token was issued and nothing was stored')), ctx.output, () => '');
    return;
  }
  const issued = await selfIssueToken(
    { apiUrl: ctx.apiUrl, grant: grant.value, input: input.value, headers: { 'Taskoid-Source': 'cli', ...hostHeaders(hostname()) } },
    globalFetch,
    signal,
  );
  if (!issued.ok) {
    await revokeGrant(grant.value);
    emit(issued, ctx.output, () => '');
    return;
  }
  if (flags.save !== true) { emitIssued(ctx, issued); return; }
  const workspace = signal.aborted ? null : await savedWorkspace(ctx, issued.value.secret);
  if (signal.aborted) { emitIssued(ctx, ok({ ...issued.value, saved: false, workspace: null })); return; }
  const saved = await saveActiveProfile(ctx, { token: issued.value.secret, tenant: workspace }, signal);
  if (!saved.ok) {
    emitIssued(ctx, ok({ ...issued.value, saved: false, workspace: null }));
    console.error(`taskoid: warning: the new token was not stored as the credential for ${ctx.origin}: ${saved.error.message}`);
    process.exitCode = EXIT_CODE_BY_ERROR_CODE[saved.error.code];
    return;
  }
  emitIssued(ctx, ok({ ...issued.value, saved: true, workspace }));
  if (!ctx.output.json) console.error(`Saved ${issued.value.token.displayPrefix} as the credential for ${ctx.origin}${workspace === null ? '' : ` @ ${workspace}`}`);
});

apiTokens.command('create').description('Mint an API token; the secret is printed once')
  .requiredOption('--name <name>')
  .requiredOption('--scope <scope...>', 'scopes, e.g. tasks:read tasks:create (comma-separated also works)')
  .option('--project <KEY|prj_...>', 'limit the token to these projects, comma-separated (default: all, including future ones)')
  .option('--expires-in-days <days>')
  .option('--agent-kind <kind>', 'mint an agent token for this agent kind (needs --agent-host)')
  .option('--agent-host <host>', 'the machine the agent token runs on')
  .option('--self-issue', 'mint a personal token from a one-shot OAuth sign-in (pat:issue) instead of the stored session; the sign-in grant is spent on the token')
  .option('--device', 'with --self-issue: approve the sign-in on another device by entering a short code (RFC 8628)')
  .option('--save', 'with --self-issue: store the new token as this profile\'s credential')
  .option('--no-browser', 'with --self-issue: print the sign-in URL instead of opening a browser')
  .option('--timeout <seconds>', 'with --self-issue: how long to wait for the sign-in')
  .action(async (raw: unknown) => {
    const ctx = issuingCtx();
    const options = parseArgs(tokenCreateOptionsSchema, raw, ctx.output);
    if (options === undefined) return;
    const flags = parseArgs(selfIssueFlagsSchema, raw, ctx.output);
    if (flags === undefined) return;
    const flagProblem = selfIssueFlagProblem(flags);
    if (flagProblem !== null) { emit(err(validation(flagProblem)), ctx.output, () => ''); return; }
    const projectIds: string[] = [];
    for (const ref of tokenProjectRefs(options)) {
      const resolved = await resolveProject(ctx.api, ref, true);
      if (!resolved.ok) { emit(resolved, ctx.output, () => ''); return; }
      if (resolved.value !== undefined) projectIds.push(resolved.value);
    }
    if (flags.selfIssue === true) {
      await createTokenFromSignIn(ctx, options, projectIds, flags);
      return;
    }
    const input = tokenCreateInput(options, projectIds);
    if (!input.ok) { emit(input, ctx.output, () => ''); return; }
    emitIssued(ctx, await ctx.api.createToken(input.value));
  });

apiTokens.command('rotate <id>').description('Issue a successor token; the old one keeps working for the overlap, or stops at once with --compromised')
  .option('--scope <scope...>', 'narrow or change the scopes of the successor')
  .option('--expires-in-days <days>')
  .option('--overlap-seconds <seconds>', 'how long the old token keeps working (default 3600)')
  .option('--compromised', 'the token leaked: revoke the old one immediately, with no overlap')
  .action(async (id: string, raw: unknown) => {
    const ctx = issuingCtx();
    const tokenId = parseArgs(apiTokenIdSchema, id, ctx.output);
    if (tokenId === undefined) return;
    const options = parseArgs(tokenRotateOptionsSchema, raw, ctx.output);
    if (options === undefined) return;
    const input = tokenRotateInput(options);
    if (!input.ok) { emit(input, ctx.output, () => ''); return; }
    emitIssued(ctx, await ctx.api.rotateToken(tokenId, input.value));
  });

apiTokens.command('revoke <id>').description('Revoke an API token at once')
  .option('--reason <text>')
  .action(async (id: string, raw: { reason?: string }) => {
    const ctx = cliCtx();
    const args = parseArgs(tokenRevokeArgsSchema, { id, input: raw.reason === undefined ? {} : { reason: raw.reason } }, ctx.output);
    if (args === undefined) return;
    emit(await ctx.api.revokeToken(args.id, args.input), ctx.output, (data) => `revoked ${data.token.id} ${data.token.displayPrefix}`);
  });

program.command('whoami').description('Current user and active tenant').action(async () => {
  const ctx = cliCtx();
  const me = await ctx.api.me();
  const credentials = ctx.oauth?.credentials() ?? null;
  const result = me.ok && credentials !== null ? ok({ ...me.value, oauth: oauthSummary(credentials) }) : me;
  emit(result, ctx.output, (value) => {
    const line = value.tenant
      ? `${value.email} @ ${value.tenant.name} (${value.tenant.slug}, staff: ${value.tenant.staffRole ?? 'none'})`
      : `${value.email} (no tenant selected)`;
    return credentials === null ? line : `${line}\nOAuth sign-in: access token valid until ${credentials.expiresAt}, renews automatically`;
  });
});

program.command('me').description('Current workspace, actor and Inbox').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.currentMe(), ctx.output, (me) => `${me.email} @ ${me.workspace.name} (${me.workspace.id})`);
});
const workspace = program.command('workspace').description('Current workspace settings');
workspace.command('show').description('Show the workspace name, timezone, week start and locale').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.workspace(), ctx.output, (value) => `${value.name} (${value.id})`);
});
workspace.command('update').description('Change workspace settings (owner, human session)').option('--name <name>').option('--timezone <timezone>')
  .option('--week-start <day>').option('--locale <locale>')
  .action(async (options: { name?: string; timezone?: string; weekStart?: string; locale?: string }) => {
    const ctx = cliCtx();
    const input = parseArgs(workspaceUpdateSchema, { ...options, ...(options.weekStart === undefined ? {} : { weekStart: Number(options.weekStart) }) }, ctx.output);
    if (!input) return;
    emit(await ctx.api.updateWorkspace(input, undefined, ctx.dryRun), ctx.output, (value) => 'dryRun' in value ? 'preview' : `${value.name} (${value.locale})`);
  });

const tenant = program.command('tenant').description('Tenant staff access');

tenant.command('list').description('Tenants you administer').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listTenants(), ctx.output, (data) =>
    data.tenants.length === 0
      ? 'no staff tenants'
      : data.tenants
          .map((m) => `${m.tenant.slug}\t${m.tenant.name}\t(${m.staffRole})`)
          .join('\n'),
  );
});

tenant
  .command('create <name...>')
  .description('Create a tenant and become its owner')
  .option('--slug <slug>', 'tenant slug')
  .action(async (nameWords: string[], options: { slug?: string }) => {
    const ctx = cliCtx();
    const name = nameWords.join(' ');
    const slug = options.slug ?? normalizeSlug(name);
    const input = parseArgs(tenantCreateInputSchema, { slug, name }, ctx.output);
    if (input === undefined) return;
    emit(await ctx.api.createTenant(input), ctx.output, (data) =>
      `created tenant: ${data.tenant.name} (${data.tenant.slug})`,
    );
  });

tenant
  .command('switch <slug>')
  .description('Set the active tenant for subsequent commands')
  .action(async (slugArg: string) => {
    const ctx = cliCtx();
    const input = parseArgs(tenantSwitchArgsSchema, { slug: slugArg }, ctx.output);
    if (input === undefined) return;
    const { slug } = input;
    const tenants = await ctx.api.listTenants();
    if (!tenants.ok) {
      emit(tenants, ctx.output, () => '');
      return;
    }
    const membership = tenants.value.tenants.find((m) => m.tenant.slug === slug);
    if (!membership) {
      emit(
        err(notFound(`You do not administer any tenant with slug "${slug}"`)),
        ctx.output,
        () => '',
      );
      return;
    }
    const saved = await saveActiveProfile(ctx, { tenant: slug });
    if (!saved.ok) {
      emit(saved, ctx.output, () => '');
      return;
    }
    emit(ok(membership), ctx.output, (m) => `active tenant: ${m.tenant.name} (${m.tenant.slug})`);
  });

const origin = program.command('origin').description('API-origin profiles');

origin.command('list').description('List configured API origins').action(() => {
  const ctx = cliCtx(false, true, false);
  const origins = Object.entries(ctx.config.profiles)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([profileOrigin, profile]) => ({
      origin: profileOrigin,
      current: profileOrigin === ctx.config.currentOrigin,
      hasToken: profile.token !== null || (profile.oauth ?? null) !== null,
      ...(profile.authMode === undefined ? {} : { authMode: profile.authMode }),
      ...(profile.transport === undefined ? {} : { transport: profile.transport }),
      tenant: profile.tenant,
    }));
  emit(ok({ origins }), ctx.output, (data) =>
    data.origins.length === 0
      ? 'no configured origins'
      : data.origins
          .map(
            (entry) =>
              `${entry.current ? '*' : ' '} ${entry.origin}\ttoken=${entry.hasToken ? 'present' : 'absent'}${
                entry.tenant === null ? '' : `\ttenant=${entry.tenant}`
              }${entry.authMode === undefined ? '' : `\tauth=${entry.authMode}`}${entry.transport === undefined ? '' : `\ttransport=${entry.transport}`}`,
          )
          .join('\n'),
  );
});

origin
  .command('use <url>')
  .description('Select an API origin without making a network call')
  .option('--auth-mode <mode>', 'profile authentication: better-auth or tailscale-single-owner')
  .option('--transport <transport>', 'send every request through a local broker that holds the token: ztab:<pool>/<secret>, or none to connect directly')
  .action(async (url: string, options: { authMode?: string; transport?: string }) => {
    const ctx = cliCtx(false, true, false);
    const input = parseArgs(originUseArgsSchema, { url, ...options }, ctx.output);
    if (input === undefined) return;
    const selectedOrigin = apiOrigin(input.url);
    const mode = input.authMode === undefined ? {} : { authMode: input.authMode };
    const { transport } = input;
    const patch = { ...mode, ...(transport === undefined ? {} : { transport: transport === NO_TRANSPORT ? undefined : transport }) };
    const saved = await updateStoredConfig((config) => {
      const stored = config.profiles[selectedOrigin];
      return transport !== undefined && transport !== NO_TRANSPORT && ((stored?.token ?? null) !== null || (stored?.oauth ?? null) !== null)
        ? err(validation(`This machine stores a credential for ${selectedOrigin}; run \`taskoid --origin ${selectedOrigin} logout\` before you select a transport that must not hold one`))
        : ok(updateOriginProfile(config, selectedOrigin, patch, true));
    });
    if (!saved.ok) {
      emit(saved, ctx.output, () => '');
      return;
    }
    emit(ok({ origin: selectedOrigin, ...mode, ...(transport === undefined ? {} : { transport }) }), ctx.output,
      (data) => `active origin: ${data.origin}${data.authMode === undefined ? '' : ` (${data.authMode})`}${data.transport === undefined ? '' : ` through ${data.transport}`}`);
  });

const todo = program.command('todo').description('Todos in the active tenant');

todo.command('list').description('List todos').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listTodos(), ctx.output, (data) =>
    data.todos.length === 0
      ? 'no todos'
      : data.todos.map((t) => `- ${t.title}  (${t.id.slice(0, 8)})`).join('\n'),
  );
});

todo
  .command('add <title...>')
  .description('Add a todo')
  .action(async (titleWords: string[]) => {
    const ctx = cliCtx();
    const input = parseArgs(todoCreateInputSchema, { title: titleWords.join(' ') }, ctx.output);
    if (input === undefined) return;
    emit(await ctx.api.addTodo(input), ctx.output, (data) =>
      `added: ${data.todo.title} (${data.todo.id.slice(0, 8)})`,
    );
  });

const preview = (data: { changes: unknown[]; warnings: string[] }): string =>
  [`dry run: ${String(data.changes.length)} change(s) planned, nothing applied`, ...data.warnings.map((warning) => `warning: ${warning}`)].join('\n');
const projectLine = (p: { key: string; name: string; id: string; archivedAt: string | null }): string =>
  `${p.key}\t${p.name}\t(${p.id})${p.archivedAt === null ? '' : '\tarchived'}`;
const statusLine = (s: { name: string; category: string; id: string; wipLimit?: number | null }): string => `${s.name}\t${s.category}${s.wipLimit == null ? '' : `\twip ${s.wipLimit}`}\t(${s.id})`;
const wipLimitOption = (value: unknown) => value === undefined ? {} : { wipLimit: value === 'null' ? null : Number(value) };
const taskWritten = (verb: string) => (data: { task: { ref: string }; warnings?: { code: string; count: number; limit: number }[] | undefined }) =>
  [`${verb}: ${data.task.ref}`, ...(data.warnings ?? []).map((warning) => `warning: ${warning.code} (${warning.count} > ${warning.limit})`)].join('\n');
const sectionLine = (s: { name: string; id: string }): string => `${s.name}\t(${s.id})`;
const labelLine = (l: { name: string; id: string }): string => `${l.name}\t(${l.id})`;
const pageLines = <T>(data: { items: T[]; nextCursor: string | null }, empty: string, line: (item: T) => string, more: string): string => [
  ...(data.items.length === 0 ? [empty] : data.items.map(line)),
  ...(data.nextCursor === null ? [] : [`more: ${more} --cursor ${data.nextCursor}`]),
].join('\n');

const shellWord = (value: string): string => /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
const moreCommand = (base: string, flags: Record<string, string | number | boolean | undefined>): string =>
  [base, ...Object.entries(flags).flatMap(([flag, value]) => value === undefined || value === false ? [] : value === true ? [flag] : [flag, shellWord(String(value))])].join(' ');
const invocationFlags = (): Record<string, string | undefined> => {
  const flags = program.opts<LocationFlags>();
  return { '--origin': originSettingOf(flags, process.env)?.value, '--workspace': workspaceSettingOf(flags, process.env)?.value };
};

const auditListArgsSchema = auditQuerySchema.extend({ all: z.boolean() });

const audit = program.command('audit').description('Workspace audit log (owner/admin)');
audit.command('list').description('List audit events, one page at a time').option('--cursor <cursor>').option('--limit <limit>', 'page size', '50')
  .option('--all', 'follow nextCursor and list every page', false)
  .action(async (options: { cursor?: string; limit: string; all: boolean }) => {
    const ctx = cliCtx();
    const input = parseArgs(auditListArgsSchema, options, ctx.output);
    if (!input) return;
    const { all, ...query } = input;
    const result = all
      ? await collectPages((cursor) => ctx.api.listAudit({ ...query, ...(cursor === undefined ? {} : { cursor }) }))
      : await ctx.api.listAudit(query);
    emit(result, ctx.output, (data) => pageLines(data, 'no audit events', (event) => `${event.seq} ${event.action} ${event.entityId}`, moreCommand('taskoid audit list', { '--limit': query.limit === 50 ? undefined : query.limit })));
  });

audit.command('revert <audId>').description('Restore the values an audit event replaced')
  .action(async (id: string) => {
    const ctx = cliCtx();
    emit(await ctx.api.revertAudit(id, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `reverted: ${data.revertedEventId} (${data.entityType} ${data.entity.id})`);
  });

const trashListArgsSchema = trashQuerySchema.omit({ entityType: true }).extend({ type: trashQuerySchema.shape.entityType, all: z.boolean() });
program.command('trash').description('Deleted tasks, projects, labels, epics and comments (kept 30 days)')
  .command('list').description('List deleted items, newest first').option('--type <task|project|label|epic|comment>').option('--cursor <cursor>').option('--limit <n>').option('--all', 'follow every page', false)
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const input = parseArgs(trashListArgsSchema, options, ctx.output);
    if (!input) return;
    const { all, type, ...page } = input;
    const query = { ...page, ...(type === undefined ? {} : { entityType: type }) };
    const result = all ? await collectPages((cursor) => ctx.api.listTrash({ ...query, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.listTrash(query);
    emit(result, ctx.output, (data) => pageLines(data, 'trash is empty', (item) => `- ${item.entityType} ${item.ref ?? item.name} ${item.name} (${item.id}) deleted ${item.deletedAt}`, moreCommand('taskoid trash list', { '--type': type, '--limit': page.limit })));
  });

const resolveProject = async (api: ApiClient, value: string | undefined, includeArchived = false) => {
  if (!value || value.startsWith('prj_')) return ok(value);
  const projects = await collectPages((cursor) => api.projects({ ...(cursor ? { cursor } : {}), ...(includeArchived ? { includeArchived: 'true' } : {}) }));
  if (!projects.ok) return projects;
  const match = projects.value.items.find((p) => p.key === value.toUpperCase());
  return match ? ok(match.id) : err(validation('Project key not found'));
};

const resolveEpic = async (api: ApiClient, value: string | undefined) => {
  if (value === undefined || value === 'null' || value.startsWith('epc_')) return ok(value === 'null' ? null : value);
  const epic = await api.getEpic(value);
  return epic.ok ? ok(epic.value.id) : epic;
};

const withProjectScope = (command: Command): Command => command
  .option('--project <KEY|prj_>', 'project key or id')
  .addOption(new Option('--project-id <prj_>', 'alias of --project').hideHelp());

const scopedProjectId = async (ctx: CliCtx, raw: Record<string, unknown>): Promise<string | undefined> => {
  const value = z.string().optional().safeParse(raw['project'] ?? raw['projectId']);
  if (!value.success || value.data === undefined) {
    emit(err(validation('--project <KEY|prj_> is required')), ctx.output, () => '');
    return undefined;
  }
  const resolved = await resolveProject(ctx.api, value.data, true);
  if (!resolved.ok) { emit(resolved, ctx.output, () => ''); return undefined; }
  return resolved.value;
};

const projectScopeValue = (raw: Record<string, unknown>): string | undefined => z.string().optional().parse(raw['project'] ?? raw['projectId']);

const entityInProject = (ctx: CliCtx, id: string, entity: { projectId: string }, projectId: string, given: string): boolean => {
  if (entity.projectId === projectId) return true;
  emit(err(validation(`${id} is not in project ${given}`, { projectId: entity.projectId })), ctx.output, () => '');
  return false;
};

const scopeCheck = async (ctx: CliCtx, raw: Record<string, unknown>): Promise<{ projectId: string; given: string } | undefined | null> => {
  const given = projectScopeValue(raw);
  if (given === undefined) return undefined;
  const resolved = await resolveProject(ctx.api, given, true);
  if (!resolved.ok) { emit(resolved, ctx.output, () => ''); return null; }
  return { projectId: resolved.value ?? given, given };
};

const inProjectScope = async (ctx: CliCtx, raw: Record<string, unknown>, id: string, load: (id: string) => Promise<Result<{ projectId: string }, AppError>>): Promise<boolean> => {
  const scope = await scopeCheck(ctx, raw);
  if (scope === null) return false;
  if (scope === undefined) return true;
  const entity = await load(id);
  if (!entity.ok && entity.error.code === 'not_found') return true;
  if (!entity.ok) { emit(entity, ctx.output, () => ''); return false; }
  return entityInProject(ctx, id, entity.value, scope.projectId, scope.given);
};

const withoutProjectScope = (raw: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'project' && key !== 'projectId'));

const withPaging = (command: Command): Command => command
  .option('--cursor <cursor>').option('--limit <n>').option('--include-archived', 'include archived rows').option('--all', 'follow every page');

const optionsRecord = (options: unknown): Record<string, unknown> => z.record(z.string(), z.unknown()).parse(options);
const noneToNull = (fields: Record<string, unknown>, ...keys: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, keys.includes(key) && value === 'none' ? null : value]));

const project = program.command('project').description('Projects in the active workspace');
withPaging(project.command('list').description('List projects, one page at a time'))
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const { all, includeArchived, ...query } = optionsRecord(options);
    const input = parseArgs(projectsListQuerySchema, { ...query, ...(includeArchived === true ? { includeArchived: 'true' } : {}) }, ctx.output);
    if (!input) return;
    const result = all === true ? await collectPages((cursor) => ctx.api.projects({ ...input, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.projects(input);
    emit(result, ctx.output, (data) => pageLines(data, 'no projects', projectLine, moreCommand('taskoid project list', { '--include-archived': input.includeArchived === 'true', '--limit': input.limit })));
  });
project.command('get <id>').alias('show').description('Show one project').action(async (id: string) => {
  const ctx = cliCtx();
  emit(await ctx.api.projectGet(id), ctx.output, projectLine);
});
const projectFields = (command: Command): Command => command
  .option('--key <value>').option('--name <value>').option('--description <value>').option('--color <value>').option('--icon <value>', 'symbol name, or none')
  .option('--sensitivity <value>').option('--parent-id <value>', 'project id, or none for a root project').option('--estimate-scheme <value>');
projectFields(project.command('create').alias('add').description('Create a project'))
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const input = parseArgs(projectCreateInputSchema, noneToNull(optionsRecord(options), 'parentId', 'icon'), ctx.output);
    if (input) emit(await ctx.api.projectCreate(input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `created: ${projectLine(data)}`);
  });
projectFields(project.command('update <id>').description('Change project fields'))
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const input = parseArgs(projectUpdateInputSchema, noneToNull(optionsRecord(options), 'parentId', 'icon'), ctx.output);
    if (input) emit(await ctx.api.projectUpdate(id, input, undefined, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `updated: ${projectLine(data)}`);
  });
for (const [verb, method] of [['archive', 'projectArchive'], ['unarchive', 'projectUnarchive'], ['delete', 'projectDelete']] as const) {
  project.command(`${verb} <id>`).description(`${verb[0]?.toUpperCase() ?? ''}${verb.slice(1)} a project`).action(async (id: string) => {
    const ctx = cliCtx();
    emit(await ctx.api[method](id, {}, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `${verb}d: ${projectLine(data)}`);
  });
}
project.command('restore <id>').description('Restore a deleted project from the trash').action(async (id: string) => {
  const ctx = cliCtx();
  emit(await ctx.api.projectRestore(id, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `restored: ${projectLine(data)}`);
});

const outboxOption = z.object({ outboxDir: z.string().min(1).optional() });
const outboxPath = (path?: string): string => path === undefined ? defaultOutboxDir(process.env, homedir()) : resolvePath(path);

const statusSet = program.command('status-set').alias('status')
  .description("A project's workflow statuses; bare `taskoid status` reports the current WorkLog, server reachability and last sync and never fails offline")
  .option('--outbox-dir <path>', 'local hook outbox to inspect')
  .action(async (options: unknown, command: Command) => {
    if (command.parent?.args[0] !== 'status') {
      command.help({ error: true });
      return;
    }
    const ctx = cliCtx();
    const input = parseArgs(outboxOption, options, ctx.output);
    if (input === undefined) return;
    emit(ok(await collectStatus({
      outboxDir: outboxPath(input.outboxDir),
      api: ctx.api, origin: ctx.origin, workspace: ctx.tenant, resolution: resolveRepoConfig(process.cwd()), authMode: cliAuthMode(ctx), ...probeTimeout(ctx),
      env: process.env, host: hostHeaders(hostname())['Taskoid-Host'],
    })), ctx.output, statusLines);
  });
withProjectScope(withPaging(statusSet.command('list').description('List the statuses of a project')))
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = optionsRecord(options);
    const { all, includeArchived, ...query } = withoutProjectScope(raw);
    const scoped = await scopedProjectId(ctx, raw);
    if (scoped === undefined) return;
    const input = parseArgs(projectChildrenQuerySchema, { ...query, projectId: scoped, ...(includeArchived === true ? { includeArchived: 'true' } : {}) }, ctx.output);
    if (!input) return;
    const result = all === true ? await collectPages((cursor) => ctx.api.statuses({ ...input, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.statuses(input);
    emit(result, ctx.output, (data) => pageLines(data, 'no statuses', statusLine, moreCommand('taskoid status-set list', { '--project': scoped, '--include-archived': input.includeArchived === 'true', '--limit': input.limit })));
  });
withProjectScope(statusSet.command('get <id>').alias('show').description('Show one status')).action(async (id: string, options: unknown) => {
  const ctx = cliCtx();
  const scope = await scopeCheck(ctx, optionsRecord(options));
  if (scope === null) return;
  const result = await ctx.api.statusGet(id);
  if (result.ok && scope !== undefined && !entityInProject(ctx, id, result.value, scope.projectId, scope.given)) return;
  emit(result, ctx.output, statusLine);
});
withProjectScope(statusSet.command('create').alias('add').description('Add a status to a project'))
  .option('--name <value>').option('--category <value>').option('--color <value>').option('--is-default').option('--wip-limit <n|null>')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = optionsRecord(options);
    const { wipLimit, ...fields } = withoutProjectScope(raw);
    const scoped = await scopedProjectId(ctx, raw);
    if (scoped === undefined) return;
    const input = parseArgs(statusCreateInputSchema, { ...fields, ...wipLimitOption(wipLimit), projectId: scoped }, ctx.output);
    if (input) emit(await ctx.api.statusCreate(input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `created: ${statusLine(data)}`);
  });
withProjectScope(statusSet.command('update <id>').description('Rename, recolor, reorder, archive or make a status the default'))
  .option('--name <value>').option('--color <value>').option('--before <value>').option('--after <value>').option('--is-default').option('--archived').option('--no-archived').option('--wip-limit <n|null>')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = optionsRecord(options);
    const { before, after, wipLimit, ...changes } = withoutProjectScope(raw);
    const input = parseArgs(statusUpdateInputSchema, { ...changes, ...wipLimitOption(wipLimit), ...(before === undefined && after === undefined ? {} : { position: { before, after } }) }, ctx.output);
    if (input && await inProjectScope(ctx, raw, id, ctx.api.statusGet)) emit(await ctx.api.statusUpdate(id, input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `updated: ${statusLine(data)}`);
  });
withProjectScope(statusSet.command('delete <id>').description('Delete a status, moving its tasks to a replacement')).option('--replacement-status-id <value>')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = optionsRecord(options);
    const input = parseArgs(statusDeleteInputSchema, withoutProjectScope(raw), ctx.output);
    if (input && await inProjectScope(ctx, raw, id, ctx.api.statusGet)) emit(await ctx.api.statusDelete(id, input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `deleted: ${statusLine(data)}`);
  });

const section = program.command('section').description("A project's sections");
withProjectScope(withPaging(section.command('list').description('List the sections of a project')))
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = optionsRecord(options);
    const { all, includeArchived, ...query } = withoutProjectScope(raw);
    const scoped = await scopedProjectId(ctx, raw);
    if (scoped === undefined) return;
    const input = parseArgs(projectChildrenQuerySchema, { ...query, projectId: scoped, ...(includeArchived === true ? { includeArchived: 'true' } : {}) }, ctx.output);
    if (!input) return;
    const result = all === true ? await collectPages((cursor) => ctx.api.sections({ ...input, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.sections(input);
    emit(result, ctx.output, (data) => pageLines(data, 'no sections', sectionLine, moreCommand('taskoid section list', { '--project': scoped, '--include-archived': input.includeArchived === 'true', '--limit': input.limit })));
  });
withProjectScope(section.command('get <id>').alias('show').description('Show one section')).action(async (id: string, options: unknown) => {
  const ctx = cliCtx();
  const scope = await scopeCheck(ctx, optionsRecord(options));
  if (scope === null) return;
  const result = await ctx.api.sectionGet(id);
  if (result.ok && scope !== undefined && !entityInProject(ctx, id, result.value, scope.projectId, scope.given)) return;
  emit(result, ctx.output, sectionLine);
});
withProjectScope(section.command('create').alias('add').description('Add a section to a project')).option('--name <value>')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = optionsRecord(options);
    const fields = withoutProjectScope(raw);
    const scoped = await scopedProjectId(ctx, raw);
    if (scoped === undefined) return;
    const input = parseArgs(sectionCreateInputSchema, { ...fields, projectId: scoped }, ctx.output);
    if (input) emit(await ctx.api.sectionCreate(input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `created: ${sectionLine(data)}`);
  });
withProjectScope(section.command('update <id>').description('Rename or reorder a section')).option('--name <value>').option('--before <value>').option('--after <value>')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = optionsRecord(options);
    const { before, after, ...changes } = withoutProjectScope(raw);
    const input = parseArgs(sectionUpdateInputSchema, { ...changes, ...(before === undefined && after === undefined ? {} : { position: { before, after } }) }, ctx.output);
    if (input && await inProjectScope(ctx, raw, id, ctx.api.sectionGet)) emit(await ctx.api.sectionUpdate(id, input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `updated: ${sectionLine(data)}`);
  });
for (const [verb, method] of [['archive', 'sectionArchive'], ['delete', 'sectionDelete']] as const) {
  withProjectScope(section.command(`${verb} <id>`).description(`${verb[0]?.toUpperCase() ?? ''}${verb.slice(1)} a section`)).action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    if (await inProjectScope(ctx, optionsRecord(options), id, ctx.api.sectionGet)) emit(await ctx.api[method](id, {}, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `${verb}d: ${sectionLine(data)}`);
  });
}

const task = program.command('task').description('Tasks in the active workspace');

task.command('list').description('List tasks, one page at a time')
  .option('--cursor <cursor>').option('--limit <n>').option('--all', 'follow all pages', false)
  .option('--project <KEY|prj_>').option('--status <sts_>').option('--label <lbl_>').option('--epic <epc_|E-n>')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = parseArgs(z.object({ cursor: z.string().optional(), limit: z.string().optional(), all: z.boolean(), project: z.string().optional(), status: z.string().optional(), label: z.string().optional(), epic: z.string().optional() }).strict(), options, ctx.output);
    if (!raw) return;
    const scoped = await resolveProject(ctx.api, raw.project, true);
    if (!scoped.ok) { emit(scoped, ctx.output, () => ''); return; }
    if (raw.epic === 'null') { emit(err(validation('task list --epic takes an epic id or ref; null is not a filter')), ctx.output, () => ''); return; }
    const epic = await resolveEpic(ctx.api, raw.epic);
    if (!epic.ok) { emit(epic, ctx.output, () => ''); return; }
    const query = parseArgs(tasksFilterSchema, { cursor: raw.cursor, limit: raw.limit, projectId: scoped.value, statusId: raw.status, labelId: raw.label, epicId: epic.value ?? undefined }, ctx.output);
    if (!query) return;
    const result = raw.all ? await collectPages((cursor) => ctx.api.listTasks({ ...query, ...(cursor ? { cursor } : {}) })) : await ctx.api.listTasks(query);
    const more = ['taskoid task list', ...(query.projectId ? ['--project', query.projectId] : []), ...(query.epicId ? ['--epic', query.epicId] : []), ...(query.statusId ? ['--status', query.statusId] : []), ...(query.labelId ? ['--label', query.labelId] : []), ...(query.limit ? ['--limit', String(query.limit)] : [])].join(' ');
    emit(result, ctx.output, (data) => pageLines(data, 'no tasks', (t) => `- ${t.ref} ${t.title} (${t.id})`, more));
  });

task.command('get <idOrRef>').alias('show').description('Show one task with its labels and relations').action(async (id: string) => {
  const ctx = cliCtx();
  emit(await ctx.api.getTask(id), ctx.output, (value) => [value.task.ref + ' ' + value.task.title, value.task.description, 'labels: ' + value.labels.map((l) => l.name).join(', '), 'due: ' + JSON.stringify(value.task.due), ...value.relations.map(({ id: relationId, kind, direction, task: other }) => kind + ' (' + direction + '): ' + other.ref + ' ' + other.title + ' (' + relationId + ')')].join('\n'));
});

const relationFlags = [
  { option: '--blocks', key: 'blocks', kind: 'blocks' },
  { option: '--blocked-by', key: 'blockedBy', kind: 'blocked_by' },
  { option: '--relates-to', key: 'relatesTo', kind: 'relates_to' },
  { option: '--duplicate-of', key: 'duplicateOf', kind: 'duplicate_of' },
] as const;
const relationOptions = z.strictObject({ blocks: z.string().optional(), blockedBy: z.string().optional(), relatesTo: z.string().optional(), duplicateOf: z.string().optional(), relation: taskRelationIdSchema.optional() });
const relationLine = (data: TaskRelationWriteResult) => data.relation.id + ' ' + data.relation.kind;
const resolveTaskRelation = async (ctx: CliCtx, other: string, kind: TaskRelationCreateInput['kind']): Promise<Result<TaskRelationCreateInput, AppError>> => {
  if (taskIdSchema.safeParse(other).success) return ok({ kind, taskId: other });
  const result = await ctx.api.getTask(other);
  return result.ok ? ok({ kind, taskId: result.value.task.id }) : result;
};
for (const verb of ['link', 'unlink'] as const) {
  const command = task.command(verb + ' <idOrRef>').description(verb === 'link' ? 'Add a relation to another task' : 'Remove a relation to another task');
  for (const flag of relationFlags) command.option(flag.option + ' <idOrRef>');
  if (verb === 'unlink') command.option('--relation <rel_>', 'remove by relation ID; use with the same --idempotency-key to retry');
  command.action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const parsed = parseArgs(relationOptions, options, ctx.output);
    if (!parsed) return;
    const unlinkById = async (relationId: string) => emit(await ctx.api.deleteTaskRelation(id, relationId, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : 'unlinked: ' + relationLine(data));
    const selected = relationFlags.flatMap(({ key, kind }) => parsed[key] === undefined ? [] : [{ kind, ref: parsed[key] }]);
    if (parsed.relation !== undefined) {
      if (selected.length > 0) { emit(err(validation('Specify either --relation or one relation kind flag')), ctx.output, () => ''); return; }
      await unlinkById(parsed.relation);
      return;
    }
    const target = selected.length === 1 ? selected[0] : undefined;
    if (!target) { emit(err(validation('Specify exactly one relation flag')), ctx.output, () => ''); return; }
    const input = await resolveTaskRelation(ctx, target.ref, target.kind);
    if (!input.ok) { emit(input, ctx.output, () => ''); return; }
    if (verb === 'link') {
      emit(await ctx.api.addTaskRelation(id, input.value, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : 'linked: ' + relationLine(data));
      return;
    }
    const current = await ctx.api.listTaskRelations(id);
    if (!current.ok) { emit(current, ctx.output, () => ''); return; }
    const edge = current.value.relations.find((relation) => relation.kind === target.kind && relation.task.id === input.value.taskId
      && (target.kind !== 'duplicate_of' || relation.direction === 'outgoing'));
    if (!edge) { emit(err(notFound('Task relation not found. To retry a prior unlink, use --relation <rel_> with the original --idempotency-key.')), ctx.output, () => ''); return; }
    await unlinkById(edge.id);
  });
}

const quickDateText = (spec: NonNullable<QuickAddPreview['task']['due']>) => spec.kind === 'date' ? spec.date : `${spec.at} ${spec.tz}`;
const quickLines = (value: QuickAddPreview): string => [
  'title: ' + value.task.title,
  ...value.tokens.map((token) => {
    const resolution = value.resolutions.find((entry) => entry.start === token.start && entry.end === token.end);
    const recurrence = token.kind === 'recurrence' && !token.recognized ? ' (not recognized)' : '';
    const date = token.kind === 'date' ? ` = ${token.field} ${quickDateText(token.value)}` : '';
    return `  [${token.kind}] ${token.text}${recurrence}${date}${resolution ? ' -> ' + (resolution.id ?? resolution.status) : ''}`;
  }),
  ...(['due', 'deadline', 'start'] as const).flatMap((field) => {
    const spec = value.task[field];
    return spec !== null && !value.tokens.some((token) => token.kind === 'date' && token.field === field) ? [`  ${field}: ${quickDateText(spec)}`] : [];
  }),
  ...value.warnings.map((warning) => `  ~ ${warning.code}: ${warning.text}`),
  ...value.blockers.map((blocker) => `  ! ${blocker.code}: ${blocker.text}`),
].join('\n');

const quickAdd = async (ctx: CliCtx, text: string, flags: { preview: boolean; acceptOneOff: boolean }) => {
  const input = parseArgs(quickAddInputSchema, { text, mode: flags.preview ? 'preview' : 'create', acceptOneOff: flags.acceptOneOff }, ctx.output);
  if (!input) return;
  emit(await ctx.api.quickAddTask(input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data)
    : data.mode === 'preview' ? quickLines(data.preview) : `added: ${data.task.ref} ${data.task.title} (${data.task.id})`);
};

task.command('add [title...]').description('Add a task; --quick parses PL/EN quick-add text instead of fields').option('--parent <tsk_>')
  .option('--project <KEY|prj_>').option('--status <sts_>').option('--section <sec_>').option('--priority <1-4>')
  .option('--due <YYYY-MM-DD>').option('--label <lbl_>', 'attach a label', (value: string, previous: string[]) => [...previous, value], [])
  .option('--external <source:id>', 'external reference', (value: string, previous: string[]) => [...previous, value], [])
  .option('--epic <epc_|E-n>', 'link the task to an epic')
  .option('--quick <text>', 'quick-add text: dates, #project, /section, @label, p1-p4, durations, assign:me')
  .option('--preview', 'with --quick: show the parsed chips and blockers without creating', false)
  .option('--accept-one-off', 'with --quick: create a recurring phrase as a one-off task', false)
  .action(async (titleWords: string[], options: unknown) => {
    const ctx = cliCtx();
    const raw = parseArgs(z.object({ parent: z.string().optional(), project: z.string().optional(), status: z.string().optional(), section: z.string().optional(), priority: z.coerce.number().optional(), due: z.string().optional(), label: z.array(z.string()), external: z.array(z.string().regex(/^[^:]+:.+$/)), epic: z.string().optional(),
      quick: z.string().optional(), preview: z.boolean(), acceptOneOff: z.boolean() }).strict(), options, ctx.output);
    if (!raw) return;
    const { quick, preview: previewOnly, acceptOneOff, label, external, ...fields } = raw;
    if (quick !== undefined) {
      if (titleWords.length > 0 || label.length > 0 || external.length > 0 || Object.values(fields).some((value) => value !== undefined)) { emit(err(validation('--quick takes the whole task as text; drop the title words and field options')), ctx.output, () => ''); return; }
      await quickAdd(ctx, quick, { preview: previewOnly, acceptOneOff });
      return;
    }
    if (previewOnly || acceptOneOff) { emit(err(validation('--preview and --accept-one-off need --quick')), ctx.output, () => ''); return; }
    const scoped = await resolveProject(ctx.api, raw.project);
    if (!scoped.ok) { emit(scoped, ctx.output, () => ''); return; }
    const epic = await resolveEpic(ctx.api, raw.epic);
    if (!epic.ok) { emit(epic, ctx.output, () => ''); return; }
    const input = parseArgs(taskCreateInputSchema, { title: titleWords.join(' '), parentId: raw.parent, projectId: scoped.value, statusId: raw.status, sectionId: raw.section, epicId: epic.value ?? undefined,
      priority: raw.priority, due: raw.due ? { kind: 'date', date: raw.due } : undefined, labelIds: raw.label,
      externalRefs: raw.external.map((ref) => ({ source: ref.slice(0, ref.indexOf(':')), id: ref.slice(ref.indexOf(':') + 1) })),
    }, ctx.output);
    if (input) emit(await ctx.api.createTask(input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `added: ${data.task.ref} ${data.task.title} (${data.task.id})`);
  });

for (const verb of ['update', 'move'] as const) {
  const command = task.command(verb + ' <idOrRef>');
  if (verb === 'update') command.alias('edit');
  command.description(verb === 'update' ? 'Change any task fields in one call' : 'Move a task to another project, status, section, parent or position')
    .option('--title <title>').option('--description <markdown>').option('--project <KEY|prj_>').option('--status <sts_>').option('--section <sec_|null>').option('--parent <tsk_|null>')
    .option('--priority <1-4>').option('--due <date|json|null>').option('--deadline <date|json|null>').option('--start <date|json|null>')
    .option('--duration-minutes <n|null>').option('--estimate <n|null>').option('--blocked <true|false>').option('--blocked-reason <text|null>').option('--assignee <act_|null>')
    .option('--external-refs <json>').option('--before <tsk_>').option('--after <tsk_>').option('--if-match <etag>').option('--cascade <complete|cancel>')
    .option('--label <lbl_>', 'replace labels', (value: string, previous: string[] = []) => [...previous, value])
    .option('--label-add <lbl_>', 'add label', (value: string, previous: string[] = []) => [...previous, value])
    .option('--label-remove <lbl_>', 'remove label', (value: string, previous: string[] = []) => [...previous, value])
    .option('--epic <epc_|E-n|null>', 'link a root task to an epic, or null to unlink')
    .action(async (id: string, options: unknown) => {
      const ctx = cliCtx(); const raw = optionsRecord(options);
      const scoped = await resolveProject(ctx.api, z.string().optional().parse(raw['project']));
      if (!scoped.ok) { emit(scoped, ctx.output, () => ''); return; }
      const epic = await resolveEpic(ctx.api, z.string().optional().parse(raw['epic']));
      if (!epic.ok) { emit(epic, ctx.output, () => ''); return; }
      try {
        const input = taskCliUpdate({ ...raw, epic: epic.value }, scoped.value);
        const ifMatch = ifMatchSchema.optional().parse(raw['ifMatch']);
        emit(await ctx.api.updateTask(id, input, ifMatch, undefined, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : taskWritten('updated')(data));
      } catch (error) { emit(err(validation(error instanceof Error ? error.message : 'Invalid task options')), ctx.output, () => ''); }
    });
}
for (const [verb, method] of [['complete', 'completeTask'], ['cancel', 'cancelTask'], ['reopen', 'reopenTask']] as const) {
  task.command(verb + ' <idOrRef>').description(`${verb[0]?.toUpperCase() ?? ''}${verb.slice(1)} a task`).option('--status <sts_>').option('--cascade <complete|cancel>').option('--if-match <etag>')
    .action(async (id: string, options: unknown) => {
      const ctx = cliCtx(); const raw = optionsRecord(options);
      const input = parseArgs(taskIntentInputSchema, { statusId: raw['status'], cascade: raw['cascade'] }, ctx.output);
      if (!input) return;
      const condition = ifMatchSchema.optional().safeParse(raw['ifMatch']);
      if (!condition.success) { emit(err(validation('Invalid If-Match validator')), ctx.output, () => ''); return; }
      emit(await ctx.api[method](id, input, condition.data, undefined, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : taskWritten(verb)(data));
    });
}

for (const [verb, method] of [['delete', 'deleteTask'], ['restore', 'restoreTask']] as const) {
  task.command(verb + ' <idOrRef>').description(verb === 'delete' ? 'Move a task to the trash' : 'Restore a task from the trash').option('--if-match <etag>')
    .action(async (id: string, options: unknown) => {
      const ctx = cliCtx(); const raw = optionsRecord(options);
      const condition = ifMatchSchema.optional().safeParse(raw['ifMatch']);
      if (!condition.success) { emit(err(validation('Invalid If-Match validator')), ctx.output, () => ''); return; }
      emit(await ctx.api[method](id, condition.data, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `${verb}d: ${data.task.ref} (${data.task.id})`);
    });
}
task.command('bulk').description('Apply up to 50 task operations from a JSON file').requiredOption('--file <path>', 'JSON array of ops, or {mode, ops}')
  .option('--partial', 'apply the valid operations and report the rest (overrides the file mode)', false)
  .action(async (options: { file: string; partial: boolean }) => {
    const ctx = cliCtx();
    let document: unknown;
    try { document = JSON.parse(readFileSync(options.file, 'utf8')); } catch (error) {
      emit(err(validation('Cannot read the bulk file: ' + (error instanceof Error ? error.message : String(error)))), ctx.output, () => '');
      return;
    }
    const envelope = Array.isArray(document) ? { ops: document } : z.object({ mode: z.unknown(), ops: z.unknown() }).partial().loose().safeParse(document).data;
    const input = parseArgs(taskBulkEnvelopeSchema, { mode: options.partial ? 'partial' : envelope?.mode ?? 'atomic', ops: envelope?.ops }, ctx.output);
    if (!input) return;
    emit(await ctx.api.bulkTasks(input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? JSON.stringify(data)
      : data.results.map((result) => result.ok ? `ok ${result.clientItemId}: ${result.op} ${result.task.ref}` : `failed ${result.clientItemId}: ${result.op} ${result.problem.code} ${result.problem.detail}`).join('\n'));
  });

const label = program.command('label').description('Workspace labels');
label.command('list').description('List every label').action(async () => {
  const ctx = cliCtx();
  emit(await collectPages((cursor) => ctx.api.listLabels(cursor ? { cursor } : {})), ctx.output, (data) => data.items.length === 0 ? 'no labels' : data.items.map(labelLine).join('\n'));
});
label.command('create <name>').alias('add').description('Create a label').option('--color <token>').action(async (name: string, options: unknown) => {
  const ctx = cliCtx();
  const input = parseArgs(newLabelSchema, { ...optionsRecord(options), name }, ctx.output);
  if (input) emit(await ctx.api.addLabel(input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `created: ${labelLine(data)}`);
});
label.command('update <id>').description('Rename or recolor a label').option('--name <name>').option('--color <token>').action(async (id: string, options: unknown) => {
  const ctx = cliCtx();
  const input = parseArgs(labelUpdateSchema, optionsRecord(options), ctx.output);
  if (input) emit(await ctx.api.updateLabel(id, input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `updated: ${labelLine(data)}`);
});
label.command('rename <id> <name>').description('Rename a label (shorthand of label update --name)').action(async (id: string, name: string) => {
  const ctx = cliCtx();
  const input = parseArgs(labelUpdateSchema, { name }, ctx.output);
  if (input) emit(await ctx.api.updateLabel(id, input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `updated: ${labelLine(data)}`);
});
for (const [verb, method] of [['delete', 'deleteLabel'], ['restore', 'restoreLabel']] as const) {
  label.command(`${verb} <id>`).description(verb === 'delete' ? 'Move a label to the trash, detaching it from every task' : 'Restore a label from the trash').action(async (id: string) => {
    const ctx = cliCtx();
    emit(await ctx.api[method](id, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `${verb}d: ${labelLine(data)}`);
  });
}

const epicLine = (e: EpicWire): string => `${e.ref}\t${e.name}\t[${e.state}]\t${e.progress.completed}/${e.progress.total - e.progress.cancelled}${e.progress.percent === null ? '' : ` (${e.progress.percent}%)`}\t(${e.id})`;
const epicWritten = (verb: string) => (data: { epic: EpicWire; tasks: { ref: string }[] } | { dryRun: true; changes: unknown[]; warnings: string[] }) => 'dryRun' in data ? preview(data)
  : [`${verb}: ${epicLine(data.epic)}`, ...data.tasks.map((t) => `  task ${t.ref}`)].join('\n');
const epicIfMatch = (ctx: CliCtx, raw: Record<string, unknown>): string | undefined | null => {
  const condition = ifMatchSchema.optional().safeParse(raw['ifMatch']);
  if (condition.success) return condition.data;
  emit(err(validation('Invalid If-Match validator')), ctx.output, () => '');
  return null;
};
const epicFields = (command: Command): Command => command.option('--description <markdown>').option('--owner <act_|null>').option('--start-on <YYYY-MM-DD|null>')
  .option('--target-on <YYYY-MM-DD|null>').option('--color <token>');
const NULLABLE_EPIC_FIELDS = new Set(['ownerActorId', 'startOn', 'targetOn']);
const epicInput = (raw: Record<string, unknown>) => Object.fromEntries(Object.entries({ name: raw['name'], description: raw['description'], ownerActorId: raw['owner'], startOn: raw['startOn'], targetOn: raw['targetOn'], color: raw['color'] })
  .filter(([, value]) => value !== undefined).map(([key, value]) => [key, value === 'null' && NULLABLE_EPIC_FIELDS.has(key) ? null : value]));

const epic = program.command('epic').description('Epics: cross-project outcomes with progress');
epic.command('list').description('List epics in workspace order, one page at a time').option('--state <planned|active|completed|cancelled>').option('--cursor <cursor>').option('--limit <n>').option('--all', 'follow every page', false)
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const { all, ...query } = optionsRecord(options);
    const input = parseArgs(epicListQuerySchema, query, ctx.output);
    if (!input) return;
    const result = all === true ? await collectPages((cursor) => ctx.api.listEpics({ ...input, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.listEpics(input);
    emit(result, ctx.output, (data) => pageLines(data, 'no epics', epicLine, moreCommand('taskoid epic list', { '--state': input.state, '--limit': input.limit })));
  });
epic.command('get <idOrRef>').alias('show').description('Show one epic with its progress').action(async (id: string) => {
  const ctx = cliCtx();
  emit(await ctx.api.getEpic(id), ctx.output, (data) => [epicLine(data), data.description].filter((line) => line !== '').join('\n'));
});
epicFields(epic.command('create <name...>').alias('add').description('Create an epic'))
  .action(async (nameWords: string[], options: unknown) => {
    const ctx = cliCtx();
    const input = parseArgs(epicCreateInputSchema, epicInput({ ...optionsRecord(options), name: nameWords.join(' ') }), ctx.output);
    if (input) emit(await ctx.api.createEpic(input, ctx.dryRun), ctx.output, epicWritten('created'));
  });
epicFields(epic.command('update <idOrRef>').alias('edit').description('Change epic fields or its position'))
  .option('--name <name>').option('--before <epc_>').option('--after <epc_>').option('--if-match <etag>')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx(); const raw = optionsRecord(options);
    const ifMatch = epicIfMatch(ctx, raw);
    if (ifMatch === null) return;
    const position = raw['before'] === undefined && raw['after'] === undefined ? {} : { position: { before: raw['before'], after: raw['after'] } };
    const input = parseArgs(epicUpdateInputSchema, { ...epicInput(raw), ...position }, ctx.output);
    if (input) emit(await ctx.api.updateEpic(id, input, ifMatch, ctx.dryRun), ctx.output, epicWritten('updated'));
  });
for (const [verb, method, past] of [['start', 'startEpic', 'started'], ['reopen', 'reopenEpic', 'reopened'], ['delete', 'deleteEpic', 'deleted'], ['restore', 'restoreEpic', 'restored']] as const) {
  epic.command(`${verb} <idOrRef>`).description(verb === 'delete' ? 'Move an epic to the trash, detaching its live tasks' : verb === 'restore' ? 'Restore an epic and re-attach its detached tasks' : `${verb[0]?.toUpperCase() ?? ''}${verb.slice(1)} an epic`)
    .option('--if-match <etag>').action(async (id: string, options: unknown) => {
      const ctx = cliCtx();
      const ifMatch = epicIfMatch(ctx, optionsRecord(options));
      if (ifMatch !== null) emit(await ctx.api[method](id, ifMatch, ctx.dryRun), ctx.output, epicWritten(past));
    });
}
for (const [verb, method, past] of [['complete', 'completeEpic', 'completed'], ['cancel', 'cancelEpic', 'cancelled']] as const) {
  const command = epic.command(`${verb} <idOrRef>`);
  if (verb === 'complete') command.alias('close');
  command.description(`${verb[0]?.toUpperCase() ?? ''}${verb.slice(1)} an epic; open tasks need --open-tasks`).option('--open-tasks <keep|detach>').option('--if-match <etag>')
    .action(async (id: string, options: unknown) => {
      const ctx = cliCtx(); const raw = optionsRecord(options);
      const ifMatch = epicIfMatch(ctx, raw);
      if (ifMatch === null) return;
      const input = parseArgs(epicCloseInputSchema, raw['openTasks'] === undefined ? {} : { openTasks: raw['openTasks'] }, ctx.output);
      if (input) emit(await ctx.api[method](id, input, ifMatch, ctx.dryRun), ctx.output, epicWritten(past));
    });
}

const card = program
  .command('card')
  .description(
    'Cards on a board in the active tenant (default: personal). ' +
      'The team board (--board team) enforces ordered columns todo->in-dev->review->done ' +
      'with WIP limits; illegal moves are rejected (validation, exit 2) naming the broken rule.',
  );

/** Parse a `--board` value into a `BoardId`, or null when it is not a known board. */
const parseBoard = (value: string): BoardId | null => {
  const parsed = boardIdSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

card
  .command('list')
  .description('List cards on a board, grouped by column')
  .option('--board <board>', 'board (personal|team)', 'personal')
  .action(async (options: { board: string }) => {
    const ctx = cliCtx();
    const board = parseBoard(options.board);
    if (board === null) {
      emit(err(validation(`--board must be personal or team, got "${options.board}"`)), ctx.output, () => '');
      return;
    }
    emit(await ctx.api.listCards(board), ctx.output, (data) =>
      data.cards.length === 0
        ? 'no cards'
        : [...data.cards]
            .sort((a, b) => a.column.localeCompare(b.column) || a.position - b.position)
            .map((c) => `- [${c.column}] ${c.title}  (${c.id.slice(0, 8)})`)
            .join('\n'),
    );
  });

card
  .command('add <title...>')
  .description('Add a card to a column (default: todo)')
  .option('--board <board>', 'board (personal|team)', 'personal')
  .option('--column <column>', 'target column', 'todo')
  .action(async (titleWords: string[], options: { board: string; column: string }) => {
    const ctx = cliCtx();
    const board = parseBoard(options.board);
    if (board === null) {
      emit(err(validation(`--board must be personal or team, got "${options.board}"`)), ctx.output, () => '');
      return;
    }
    const input = parseArgs(
      cardCreateInputSchema,
      { title: titleWords.join(' '), board, column: options.column },
      ctx.output,
    );
    if (input === undefined) return;
    emit(
      await ctx.api.addCard(input),
      ctx.output,
      (data) => `added: ${data.card.title} [${data.card.column}#${data.card.position}] (${data.card.id.slice(0, 8)})`,
    );
  });

card
  .command('move <id>')
  .description('Move a card to a column, at an optional 0-based index (default: end)')
  .option('--board <board>', 'board (personal|team)', 'personal')
  .requiredOption('--to <column>', 'destination column')
  .option('--index <n>', 'destination index within the column')
  .action(async (id: string, options: { board: string; to: string; index?: string }) => {
    const ctx = cliCtx();
    const board = parseBoard(options.board);
    if (board === null) {
      emit(err(validation(`--board must be personal or team, got "${options.board}"`)), ctx.output, () => '');
      return;
    }
    const toIndex = options.index === undefined ? Number.MAX_SAFE_INTEGER : Number(options.index);
    const input = parseArgs(
      cardMoveInputSchema,
      { cardId: id, board, toColumn: options.to, toIndex },
      ctx.output,
    );
    if (input === undefined) return;
    emit(
      await ctx.api.moveCard(input),
      ctx.output,
      (data) => `moved: ${data.card.title} -> [${data.card.column}#${data.card.position}] (${data.card.id.slice(0, 8)})`,
    );
  });

const member = program
  .command('member')
  .description('End customers (members) in the active tenant — staff only (owner/admin)');

member.command('list').description('List members').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listMembers(), ctx.output, (data) =>
    data.members.length === 0
      ? 'no members'
      : data.members
          .map((m) => {
            const tags = m.tags.length > 0 ? `  [${m.tags.join(', ')}]` : '';
            return `- ${m.email}\t${m.displayName ?? '—'}  (${m.id.slice(0, 8)})${tags}`;
          })
          .join('\n'),
  );
});

member
  .command('ensure <email>')
  .description('Idempotently find-or-create a member by email (the FR-20 entry point)')
  .option('--name <displayName>', 'display name')
  .option('--tag <tag...>', 'tag (repeatable)')
  .action(async (email: string, options: { name?: string; tag?: string[] }) => {
    const ctx = cliCtx();
    const input = parseArgs(
      memberEnsureInputSchema,
      {
        email,
        ...(options.name === undefined ? {} : { displayName: options.name }),
        ...(options.tag === undefined ? {} : { tags: options.tag }),
      },
      ctx.output,
    );
    if (input === undefined) return;
    emit(await ctx.api.ensureMember(input), ctx.output, (data) =>
      `${data.created ? 'created' : 'exists'}: ${data.member.email} (${data.member.id.slice(0, 8)})`,
    );
  });

member
  .command('update <id>')
  .description("Update a member's display name and tags")
  .option('--name <displayName>', 'set the display name')
  .option('--clear-name', 'clear the display name')
  .option('--tag <tag...>', 'replace all tags (repeatable)')
  .action(
    async (id: string, options: { name?: string; clearName?: boolean; tag?: string[] }) => {
      const ctx = cliCtx();
      const displayName = options.clearName
        ? { displayName: null }
        : options.name === undefined
          ? {}
          : { displayName: options.name };
      const input = parseArgs(
        memberUpdateInputSchema,
        { id, ...displayName, ...(options.tag === undefined ? {} : { tags: options.tag }) },
        ctx.output,
      );
      if (input === undefined) return;
      emit(await ctx.api.updateMember(input), ctx.output, (data) =>
        `updated: ${data.member.email} (${data.member.id.slice(0, 8)})`,
      );
    },
  );

member
  .command('remove <id>')
  .description('Remove a member and their tenant-scoped data (the global account is untouched)')
  .action(async (id: string) => {
    const ctx = cliCtx();
    const input = parseArgs(memberRemoveInputSchema, { id }, ctx.output);
    if (input === undefined) return;
    emit(await ctx.api.removeMember(input), ctx.output, (data) =>
      `removed: ${data.memberId} (members deleted: ${data.deleted.members})`,
    );
  });

member
  .command('export <id>')
  .description('Export one member as a JSON dump (GDPR access/portability)')
  .action(async (id: string) => {
    const ctx = cliCtx();
    const input = parseArgs(memberRemoveInputSchema, { id }, ctx.output);
    if (input === undefined) return;
    emit(await ctx.api.exportMember(input.id), ctx.output, (data) =>
      `exported ${data.member.email} at ${data.exportedAt}`,
    );
  });

const staff = program
  .command('staff')
  .description(
    'Tenant staff (owner/admin) in the active tenant — FR-8. Listing is staff-readable; ' +
      'granting and revoking admin access is owner-only. No invitations: the target user must ' +
      'already have an account (grant returns not_found otherwise).',
  );

staff.command('list').description('List the tenant staff (owner/admin)').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listStaff(), ctx.output, (data) =>
    data.staff.length === 0
      ? 'no staff'
      : data.staff.map((s) => `- ${s.email}\t${s.name}  (${s.role})`).join('\n'),
  );
});

staff
  .command('grant <email>')
  .description('Grant flat admin access to an existing account by email (owner-only)')
  .action(async (email: string) => {
    const ctx = cliCtx();
    const input = parseArgs(staffGrantInputSchema, { email }, ctx.output);
    if (input === undefined) return;
    emit(await ctx.api.grantStaff(input), ctx.output, (data) =>
      `${data.granted ? 'granted' : 'already staff'}: ${data.staff.email} (${data.staff.role})`,
    );
  });

staff
  .command('revoke')
  .description('Revoke a staff grant by --email or --user-id (owner-only; cannot revoke the last owner)')
  .option('--email <email>', 'target account email')
  .option('--user-id <userId>', 'target account id')
  .action(async (options: { email?: string; userId?: string }) => {
    const ctx = cliCtx();
    const input = parseArgs(
      staffRevokeInputSchema,
      {
        ...(options.email === undefined ? {} : { email: options.email }),
        ...(options.userId === undefined ? {} : { userId: options.userId }),
      },
      ctx.output,
    );
    if (input === undefined) return;
    emit(await ctx.api.revokeStaff(input), ctx.output, (data) =>
      `revoked: ${data.userId} (grants removed: ${data.revoked})`,
    );
  });

const domain = program
  .command('domain')
  .description(
    'Custom domains for the active tenant (US-019). Reading is staff-readable; ' +
      'adding, checking and removing a domain are owner-only. A newly added domain is ' +
      'unverified until `domain check` confirms DNS points at the deploy target.',
  );

const requiredDnsRecordsBlock = (
  records: {
    type: string;
    name: string;
    value: string;
    purpose: 'ownership-verification' | 'pointing';
  }[],
): string =>
  records.length === 0
    ? ''
    : `\n\nConfigure these DNS records\n${records
        .map(
          (record) =>
            `${record.type}  ${record.name}  ${record.value}\n  Purpose: ${record.purpose}`,
        )
        .join('\n')}`;

domain.command('list').description('List the tenant custom domains and the DNS target').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listDomains(), ctx.output, (data) => {
    const target = data.target.cname
      ? `CNAME → ${data.target.cname}`
      : data.target.ip
        ? `A → ${data.target.ip}`
        : 'no DNS target configured';
    const rows =
      data.domains.length === 0
        ? 'no domains'
        : data.domains
            .map((d) => `- ${d.domain}\t${d.verified ? 'verified' : 'pending'}`)
            .join('\n');
    return `${rows}\n(${target})`;
  });
});

domain
  .command('add <domain>')
  .description('Attach a custom domain (owner-only; starts unverified)')
  .action(async (domainArg: string) => {
    const ctx = cliCtx();
    const input = parseArgs(domainAddInputSchema, { domain: domainArg }, ctx.output);
    if (input === undefined) return;
    emit(await ctx.api.addDomain(input), ctx.output, (data) => {
      const summary = `attached: ${data.domain.domain} (${data.domain.verified ? 'verified' : 'pending'})`;
      return `${summary}${requiredDnsRecordsBlock(data.requiredDnsRecords ?? [])}`;
    });
  });

domain
  .command('check <domain>')
  .description('Re-verify a domain against the DNS target (owner-only)')
  .action(async (domainArg: string) => {
    const ctx = cliCtx();
    const input = parseArgs(domainAddInputSchema, { domain: domainArg }, ctx.output);
    if (input === undefined) return;
    emit(await ctx.api.checkDomain(input), ctx.output, (data) => {
      const summary = `${data.domain.domain}: ${data.domain.verified ? 'verified' : 'pending'} — ${data.check.detail}`;
      return `${summary}${requiredDnsRecordsBlock(data.requiredDnsRecords ?? [])}`;
    });
  });

domain
  .command('remove <domain>')
  .description('Detach a custom domain (owner-only)')
  .action(async (domainArg: string) => {
    const ctx = cliCtx();
    const input = parseArgs(domainAddInputSchema, { domain: domainArg }, ctx.output);
    if (input === undefined) return;
    emit(await ctx.api.removeDomain(input), ctx.output, (data) =>
      `removed: ${data.domain} (rows: ${data.removed})`,
    );
  });

const publicCmd = program
  .command('public')
  .description('Public, unauthenticated read-only surface (US-028) — hit with NO session');

publicCmd
  .command('profile <tenant>')
  .description('Fetch a tenant public profile with no session (content-version keyed)')
  .action(async (tenantArg: string) => {
    const ctx = cliCtx();
    const slug = parseArgs(canonicalSlugSchema, tenantArg, ctx.output);
    if (slug === undefined) return;
    // Two-step, exercising the content-version flow: discover the current
    // version, then fetch the long-cached profile keyed on it.
    const discovery = await ctx.publicApi.publicTenantDiscovery(slug);
    if (!discovery.ok) {
      emit(discovery, ctx.output, () => '');
      return;
    }
    emit(
      await ctx.publicApi.publicTenantProfile(slug, discovery.value.contentVersion),
      ctx.output,
      (profile) => `${profile.slug}\t${profile.displayName}\t(v${profile.contentVersion})`,
    );
  });

const taskComment = task.command('comment').description('Comments on a task');
taskComment.command('add <ref> <body...>').option('--kind <note|question|answer>').description('Add a Markdown comment')
  .action(async (ref: string, words: string[], options: unknown) => {
    const ctx = cliCtx();
    const input = parseArgs(newCommentSchema, { body: words.join(' '), kind: optionsRecord(options)['kind'] }, ctx.output);
    if (input) emit(await ctx.api.addComment(ref, input, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `added comment: ${data.comment.id}`);
  });
taskComment.command('list <ref>').description('List comments oldest first').option('--cursor <cursor>').option('--limit <n>').option('--all', 'follow every page', false)
  .action(async (ref: string, options: unknown) => {
    const ctx = cliCtx();
    const { all, ...raw } = optionsRecord(options);
    const page = parseArgs(pageQueryInputSchema, raw, ctx.output);
    if (!page) return;
    const result = all === true ? await collectPages((cursor) => ctx.api.listComments(ref, { ...page, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.listComments(ref, page);
    emit(result, ctx.output, (data) => pageLines(data, 'no comments', (row) => `${row.id} [${row.kind}] ${row.body}`,
      moreCommand(`taskoid task comment list ${ref}`, { '--limit': page.limit })));
  });

const comment = program.command('comment').description('Manage a comment by ID');
const commentCondition = (options: unknown) => ifMatchSchema.optional().safeParse(optionsRecord(options)['ifMatch']);
comment.command('edit <id> <body...>').description('Replace the Markdown body').option('--if-match <etag>')
  .action(async (id: string, words: string[], options: unknown) => {
    const ctx = cliCtx();
    const input = parseArgs(editCommentSchema, { body: words.join(' ') }, ctx.output);
    if (!input) return;
    const condition = commentCondition(options);
    if (!condition.success) { emit(err(validation('Invalid If-Match validator')), ctx.output, () => ''); return; }
    emit(await ctx.api.editComment(id, input, condition.data, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `edited comment: ${data.comment.id}`);
  });
for (const [verb, method] of [['delete', 'deleteComment'], ['restore', 'restoreComment']] as const) {
  comment.command(`${verb} <id>`).description(verb === 'delete' ? 'Move a comment to the trash' : 'Restore a comment from the trash').option('--if-match <etag>')
    .action(async (id: string, options: unknown) => {
      const ctx = cliCtx();
      const condition = commentCondition(options);
      if (!condition.success) { emit(err(validation('Invalid If-Match validator')), ctx.output, () => ''); return; }
      emit(await ctx.api[method](id, condition.data, ctx.dryRun), ctx.output, (data) => 'dryRun' in data ? preview(data) : `${verb}d comment: ${data.comment.id}`);
    });
}

const percentText = (percent: number | null): string => percent === null ? '-' : `${percent}%`;

const overviewLines = (data: Overview): string => [
  ...(data.projects.length === 0 ? ['no projects'] : data.projects.map((p) =>
    `${p.key}\t${p.name}\topen ${p.openCount}\tstarted ${p.startedCount}${p.nextDueOn === null ? '' : `\tdue ${p.nextDueOn}`}`)),
  ...data.epics.map((e) => `${e.ref}\t${e.name}\t[${e.state}]\t${percentText(e.progress.percent)}`),
  ...data.blocked.map((t) => `blocked\t${t.ref}\t${t.title}`),
  ...data.needsDecision.map((t) => `decide\t${t.ref}\t${t.title}\t${t.reasons.join(',')}`),
  ...data.activeWorkLogs.map((log) => `active\t${log.id}\t${log.agentKind}\t${log.host}`),
  ...data.unroutedWorkLogs.map((log) => `unrouted\t${log.id}\t${log.agentKind}\t${log.host}\t${log.repoRoot ?? log.cwd ?? '-'}`),
  ...(data.unroutedWorkLogs.length === 0 ? [] : ['route: taskoid worklog route <id> <KEY|prj_>']),
].join('\n');

const overviewArgsSchema = z.object({ project: z.string().min(1).optional() }).strict();

program.command('overview').description('Projects, epic progress, blocked work and active agent sessions at a glance')
  .option('--project <KEY|prj_>', 'narrow the overview to one project (key or prj_ id)')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = parseArgs(overviewArgsSchema, optionsRecord(options), ctx.output);
    if (!raw) return;
    const project = await resolveProject(ctx.api, raw.project);
    if (!project.ok) { emit(project, ctx.output, () => ''); return; }
    const query = parseArgs(overviewQuerySchema, { ...(project.value === undefined ? {} : { projectId: project.value }) }, ctx.output);
    if (!query) return;
    const response = await ctx.api.overview(query);
    if (response.ok && query.projectId !== undefined) {
      const compatError = checkProjectScopedOverview(response.value, query.projectId, 'overview');
      if (compatError !== null) {
        emit(err(compatError), ctx.output, () => '');
        return;
      }
    }
    emit(response, ctx.output, overviewLines);
  });

const briefArgsSchema = z.object({ project: z.string().min(1).optional(), cwd: z.string().min(1).optional() }).strict();

program.command('brief').description('Compact project brief (sanitized text <= 4 KiB; item-bounded --json with raw text in untrusted* fields; if an OAuth refresh is in flight at the 5 s deadline, output prints at 5 s and the process exits once the refresh finishes up to 10 s)')
  .option('--project <KEY|prj_>', 'project key or prj_ id (default: prj_ id from .taskoid.json)')
  .option('--cwd <dir>', 'directory to resolve .taskoid.json from when --project is omitted')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = parseArgs(briefArgsSchema, optionsRecord(options), ctx.output);
    if (!raw) return;
    const directory = resolvePath(raw.cwd ?? process.cwd());
    if (raw.project === undefined && !isDirectory(directory)) {
      emit(err(validation(`--cwd is not a directory: ${JSON.stringify(sanitizeUntrustedText(directory))}`)), ctx.output, () => '');
      return;
    }
    emit(
      await runBrief(
        (workspace) => workspace === null || workspace === ctx.tenant ? ctx.api : ctx.apiFor(ctx.idempotencyKey, workspace),
        { project: raw.project, cwd: directory, origin: ctx.origin, workspace: ctx.tenant, ...(ctx.transport === null ? {} : { timeoutMs: BROKER_BRIEF_TIMEOUT_MS }) },
      ),
      ctx.output,
      formatBrief,
    );
  });

type PortfolioBar = Portfolio['unassignedEpics'][number];
const portfolioBar = (label: string, bar: Pick<PortfolioBar, 'span' | 'percent' | 'blocked' | 'ticks'>): string => [
  label, `${bar.span.start}..${bar.span.end}`, percentText(bar.percent),
  ...(bar.blocked ? ['blocked'] : []), ...(bar.ticks.length === 0 ? [] : [`${bar.ticks.length} tick(s)`]),
].join('\t');
const epicBar = (e: PortfolioBar): string => `  ${portfolioBar(`${e.ref}\t${e.name}`, e)}`;
const portfolioLines = (data: Portfolio): string => [
  `today ${data.today} (${data.timezone})`,
  ...data.projects.flatMap((p) => [
    `${p.key}\t${p.name}`, ...p.epics.map(epicBar), ...(p.unplanned === null ? [] : [`  ${portfolioBar('unplanned', p.unplanned)}`]),
  ]),
  ...(data.unassignedEpics.length === 0 ? [] : ['no home project', ...data.unassignedEpics.map(epicBar)]),
].join('\n');

const PORTFOLIO_DAYS_BACK = 30;
const PORTFOLIO_DAYS_AHEAD = 90;
const localDay = (shiftDays: number): string => {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + shiftDays);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part, i) => String(part).padStart(i === 0 ? 4 : 2, '0')).join('-');
};
const portfolioArgsSchema = z.object({ from: z.string().optional(), to: z.string().optional(), includeClosed: z.boolean() }).strict();

program.command('portfolio').description(`Projects with their epics on a time axis (default: ${PORTFOLIO_DAYS_BACK} days back to ${PORTFOLIO_DAYS_AHEAD} days ahead)`)
  .option('--from <date>', 'first date, inclusive (YYYY-MM-DD)').option('--to <date>', 'last date, inclusive (YYYY-MM-DD)')
  .option('--include-closed', 'include epics closed in the last 90 days', false)
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = parseArgs(portfolioArgsSchema, optionsRecord(options), ctx.output);
    if (!raw) return;
    const query = parseArgs(portfolioQuerySchema, {
      from: raw.from ?? localDay(-PORTFOLIO_DAYS_BACK), to: raw.to ?? localDay(PORTFOLIO_DAYS_AHEAD), ...(raw.includeClosed ? { includeClosed: 'true' } : {}),
    }, ctx.output);
    if (query) emit(await ctx.api.portfolio(query), ctx.output, portfolioLines);
  });

const agentFeedLine = (item: AgentFeedItem): string => item.kind === 'worklog'
  ? `${item.occurredAt}\tworklog\t${item.id}\t[${item.displayState}]\t${item.agentKind}\t${item.host}\t${item.title ?? '-'}\t${item.projectId ?? 'unrouted'}`
  : `${item.occurredAt}\t${item.action}\t${item.entityId}\t${item.agentKind}\t${item.host ?? '-'}\t${item.projectId ?? '-'}`;

program.command('agent-feed').description('Agent work sessions and agent audit events, newest first, one page at a time')
  .option('--agent-kind <kind>').option('--host <label>').option('--project <KEY|prj_>').option('--action <action>')
  .option('--kind <worklog|audit>').option('--unrouted', 'only items without a project').option('--routed', 'only items with a project')
  .option('--cursor <cursor>').option('--limit <n>')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const { project: projectFlag, unrouted, routed, ...rest } = optionsRecord(options);
    if (unrouted === true && routed === true) {
      emit(err(validation('Invalid CLI arguments', { formErrors: ['--routed and --unrouted cannot be combined'], fieldErrors: {} })), ctx.output, () => '');
      return;
    }
    const project = await resolveProject(ctx.api, z.string().optional().parse(projectFlag), true);
    if (!project.ok) { emit(project, ctx.output, () => ''); return; }
    const query = parseArgs(agentFeedQuerySchema, {
      ...rest, ...(project.value ? { projectId: project.value } : {}),
      ...(unrouted === true ? { unrouted: 'true' } : routed === true ? { unrouted: 'false' } : {}),
    }, ctx.output);
    if (!query) return;
    emit(await ctx.api.agentFeed(query), ctx.output, (data) => pageLines(data, 'no agent activity', agentFeedLine, moreCommand(`${moreCommand('taskoid', invocationFlags())} agent-feed`, {
      '--agent-kind': query.agentKind, '--host': query.host, '--project': query.projectId, '--action': query.action,
      '--kind': query.kind, '--unrouted': query.unrouted === 'true', '--routed': query.unrouted === 'false', '--limit': query.limit,
    })));
  });

const worklog = program.command('worklog').description('Agent work sessions (WorkLogs) and their links to tasks');
const workLogLine = (log: WorkLogWire): string =>
  `${log.id}\t[${log.state}]\t${log.agentKind}\t${log.title ?? log.nativeThreadId ?? log.nativeSessionId}${log.projectId === null ? '\tunrouted' : `\t${log.projectId}`}`;
const workLogWritten = (verb: string) => (data: { workLog: WorkLogWire } | { dryRun: true; changes: unknown[]; warnings: string[] }) =>
  'dryRun' in data ? preview(data) : `${verb}: ${workLogLine(data.workLog)}`;
const jsonObject = (value: unknown, flag: string): Result<Record<string, unknown>, AppError> => {
  if (value === undefined) return ok({});
  let parsed: unknown;
  try { parsed = JSON.parse(z.string().parse(value)); } catch { return err(validation(`${flag} must be a JSON object`)); }
  const object = z.record(z.string(), z.unknown()).safeParse(parsed);
  return object.success ? ok(object.data) : err(validation(`${flag} must be a JSON object`));
};
const WORKLOG_TEXT_FLAGS = ['title', 'summary', 'provider', 'modelRequested', 'modelServed', 'gitBranch', 'commitSha', 'cwd', 'repoRoot', 'worktreePath', 'threadUrl', 'endedAt'] as const;
const workLogFields = (command: Command): Command => command
  .option('--title <text>', 'title; none clears it').option('--summary <text>', 'summary; none clears it').option('--state <active|idle|waiting|interrupted|failed|ended>')
  .option('--provider <text>').option('--model-requested <model>').option('--model-served <model>').option('--git-branch <branch>').option('--commit-sha <sha>')
  .option('--cwd <path>').option('--repo-root <path>').option('--worktree-path <path>').option('--thread-url <url>')
  .option('--ended-at <iso>', 'end instant; none clears it').option('--last-activity-at <iso>')
  .option('--fields <json>', 'any other WorkLog fields as a JSON object; flags win');
const workLogInput = (ctx: CliCtx, raw: Record<string, unknown>): Record<string, unknown> | undefined => {
  const fields = jsonObject(raw['fields'], '--fields');
  if (!fields.ok) { emit(fields, ctx.output, () => ''); return undefined; }
  const flags = Object.fromEntries([...WORKLOG_TEXT_FLAGS, 'state', 'lastActivityAt'].flatMap((key) => raw[key] === undefined ? [] : [[key, raw[key]]]));
  return { ...fields.value, ...noneToNull(flags, ...WORKLOG_TEXT_FLAGS) };
};
const workLogProject = async (ctx: CliCtx, value: unknown): Promise<Result<string | null | undefined, AppError>> => {
  const given = z.string().optional().parse(value);
  return given === 'none' ? ok(null) : resolveProject(ctx.api, given, true);
};
const workLogTask = async (api: ApiClient, value: string): Promise<Result<string, AppError>> => {
  if (value.startsWith('tsk_')) return ok(value);
  const task = await api.getTask(value);
  return task.ok ? ok(task.value.task.id) : task;
};
const workLogCondition = (ctx: CliCtx, raw: Record<string, unknown>): { ok: true; value: string | undefined } | null => {
  const parsed = ifMatchSchema.optional().safeParse(raw['ifMatch']);
  if (parsed.success) return ok(parsed.data);
  emit(err(validation('Invalid If-Match validator')), ctx.output, () => '');
  return null;
};
const workLogCall = (ctx: CliCtx, condition: { value: string | undefined }) =>
  ({ ...(condition.value === undefined ? {} : { ifMatch: condition.value }), dryRun: ctx.dryRun });
const hookPayload = (value: unknown): Result<Record<string, unknown>, AppError> => {
  if (value !== '-') return jsonObject(value, '--hook-payload');
  try { return jsonObject(readFileSync(0, 'utf8'), '--hook-payload'); } catch { return err(validation('--hook-payload - could not read stdin')); }
};
const sessionCapture = (agentKind: string, sessionId: string, raw: Record<string, unknown>):
  Result<{ sessionId: string; fields: Record<string, string> }, AppError> => {
  const capture = raw['capture'] !== false;
  if (sessionId === '-' && !(capture && agentKind === 'antigravity')) return err(validation('Session id - is captured only for antigravity with capture on'));
  if (!capture) return ok({ sessionId, fields: {} });
  const thread = captureT3Thread(process.env);
  if (!thread.ok) return thread;
  const fields: Record<string, string> = { ...thread.value };
  if (agentKind !== 'antigravity') return ok({ sessionId, fields });
  const payload = hookPayload(raw['hookPayload']);
  if (!payload.ok) return payload;
  const antigravity = captureAntigravitySession(payload.value, process.env);
  if (!antigravity.ok) return sessionId === '-' ? antigravity : ok({ sessionId, fields });
  const { nativeSessionId, ...paths } = antigravity.value;
  return ok({ sessionId: sessionId === '-' ? nativeSessionId : sessionId, fields: { ...fields, ...paths } });
};
const OPEN_PLATFORMS = ['darwin', 'linux', 'win32'] as const;
const openPlatformSchema = z.enum(OPEN_PLATFORMS);
const spawnExecutor = (json: boolean): OpenExecutor => (argv, cwd) => new Promise((resolve) => {
  const [command, ...args] = argv;
  if (command === undefined) { resolve(127); return; }
  const child = spawn(command, args, { ...(cwd === null ? {} : { cwd }), stdio: ['inherit', json ? process.stderr : 'inherit', 'inherit'] });
  child.on('error', () => resolve(127));
  child.on('exit', (code) => resolve(code ?? 1));
});

worklog.command('list').description('List WorkLogs by start time, one page at a time')
  .option('--project <KEY|prj_>').option('--state <state>').option('--agent-kind <kind>').option('--task <ref|tsk_>').option('--epic <ref|epc_>')
  .option('--unrouted', 'only WorkLogs without a project').option('--routed', 'only WorkLogs with a project')
  .option('--cursor <cursor>').option('--limit <n>').option('--all', 'follow every page', false)
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const { all, project: projectFlag, task: taskFlag, epic: epicFlag, unrouted, routed, ...rest } = optionsRecord(options);
    const project = await resolveProject(ctx.api, z.string().optional().parse(projectFlag), true);
    if (!project.ok) { emit(project, ctx.output, () => ''); return; }
    const task = typeof taskFlag === 'string' ? await workLogTask(ctx.api, taskFlag) : ok(undefined);
    if (!task.ok) { emit(task, ctx.output, () => ''); return; }
    if (epicFlag === 'null') { emit(err(validation('worklog list --epic takes an epic id or ref; null is not a filter')), ctx.output, () => ''); return; }
    const epic = await resolveEpic(ctx.api, z.string().optional().parse(epicFlag));
    if (!epic.ok) { emit(epic, ctx.output, () => ''); return; }
    const query = parseArgs(workLogsQuerySchema, {
      ...rest, ...(project.value ? { projectId: project.value } : {}), ...(task.value ? { taskId: task.value } : {}), ...(epic.value ? { epicId: epic.value } : {}),
      ...(unrouted === true ? { unrouted: 'true' } : routed === true ? { unrouted: 'false' } : {}),
    }, ctx.output);
    if (!query) return;
    const result = all === true ? await collectPages((cursor) => ctx.api.listWorkLogs({ ...query, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.listWorkLogs(query);
    emit(result, ctx.output, (data) => pageLines(data, 'no work logs', workLogLine, moreCommand('taskoid worklog list', {
      '--project': z.string().optional().parse(projectFlag), '--task': z.string().optional().parse(taskFlag), '--epic': z.string().optional().parse(epicFlag), '--state': query.state, '--agent-kind': query.agentKind, '--unrouted': unrouted === true, '--routed': routed === true, '--limit': query.limit,
    })));
  });
worklog.command('get <id>').alias('show').description('Show one WorkLog with its linked tasks and recent events').action(async (id: string) => {
  const ctx = cliCtx();
  emit(await ctx.api.getWorkLog(id), ctx.output, (data) => [
    workLogLine(data), ...(data.summary === null ? [] : [data.summary]),
    ...data.tasks.map((link) => `  task ${link.taskId} (${link.relation})`),
    ...data.events.map((event) => `  ${event.occurredAt} ${event.eventName} [${event.sourceEventId}]`),
  ].join('\n'));
});
workLogFields(worklog.command('upsert <agentKind> <sessionId>').description('Create or update the WorkLog of one agent session (idempotent)'))
  .option('--host <label>', 'host label (default: this machine)').option('--thread <id>', 'native thread id; groups sessions of one thread')
  .option('--agent-id <id>').option('--installation <ins_>').option('--started-at <iso>').option('--local-sequence <n>', 'monotonic client sequence; older writes are refused')
  .option('--project <KEY|prj_|none>').option('--if-match <etag>')
  .option('--no-capture', 'do not read T3CODE_* and Antigravity session details from the environment')
  .option('--hook-payload <json|->', 'Antigravity hook payload (JSON object, - reads stdin); session id - takes its conversation id')
  .action(async (agentKind: string, sessionId: string, options: unknown) => {
    const ctx = cliCtx(); const raw = optionsRecord(options);
    const condition = workLogCondition(ctx, raw);
    if (!condition) return;
    const fields = workLogInput(ctx, raw);
    if (!fields) return;
    const captured = sessionCapture(agentKind, sessionId, raw);
    if (!captured.ok) { emit(captured, ctx.output, () => ''); return; }
    const project = await workLogProject(ctx, raw['project']);
    if (!project.ok) { emit(project, ctx.output, () => ''); return; }
    const host = raw['host'] ?? hostHeaders(hostname())['Taskoid-Host'] ?? 'unknown';
    const sequence = raw['localSequence'] === undefined ? {} : { localSequence: Number(raw['localSequence']) };
    const identity = Object.fromEntries(([['nativeThreadId', 'thread'], ['agentId', 'agentId'], ['installationId', 'installation'], ['startedAt', 'startedAt']] as const)
      .flatMap(([key, flag]) => raw[flag] === undefined ? [] : [[key, raw[flag]]]));
    const input = parseArgs(workLogUpsertInputSchema, {
      ...captured.value.fields, ...fields, ...identity, ...sequence, host, ...(project.value === undefined ? {} : { projectId: project.value }),
    }, ctx.output);
    if (input) emit(await ctx.api.upsertWorkLog(agentKind, captured.value.sessionId, input, workLogCall(ctx, condition)), ctx.output, workLogWritten('saved'));
  });
workLogFields(worklog.command('update <id>').alias('edit').description('Change WorkLog fields (not its project; use worklog route)'))
  .option('--if-match <etag>')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx(); const raw = optionsRecord(options);
    const condition = workLogCondition(ctx, raw);
    if (!condition) return;
    const fields = workLogInput(ctx, raw);
    if (!fields) return;
    const input = parseArgs(workLogUpdateInputSchema, fields, ctx.output);
    if (input) emit(await ctx.api.updateWorkLog(id, input, { ifMatch: condition.value, dryRun: ctx.dryRun }), ctx.output, workLogWritten('updated'));
  });
worklog.command('link-task <id> <task>').description('Link a task (ref or tsk_) to a WorkLog; never changes the task status')
  .option('--relation <primary|supporting|review>', 'how the session relates to the task', 'primary').option('--if-match <etag>')
  .action(async (id: string, taskValue: string, options: unknown) => {
    const ctx = cliCtx(); const raw = optionsRecord(options);
    const condition = workLogCondition(ctx, raw);
    if (!condition) return;
    const input = parseArgs(workLogLinkTaskInputSchema, { relation: raw['relation'] }, ctx.output);
    if (!input) return;
    const task = await workLogTask(ctx.api, taskValue);
    if (!task.ok) { emit(task, ctx.output, () => ''); return; }
    emit(await ctx.api.linkWorkLogTask(id, task.value, input, workLogCall(ctx, condition)), ctx.output,
      (data) => 'dryRun' in data ? preview(data) : `linked: ${data.link.taskId} (${data.link.relation}) to ${data.workLog.id}`);
  });
worklog.command('event <id> <eventName>').description('Record one session event; a repeated --source-event-id is a no-op')
  .requiredOption('--source-event-id <id>', 'client-side event id used for dedupe')
  .option('--occurred-at <iso>').option('--data <json>', 'event payload as a JSON object')
  .option('--title <text>', 'none clears it').option('--summary <text>', 'none clears it').option('--state <state>').option('--ended-at <iso>', 'none clears it')
  .option('--local-sequence <n>', 'monotonic client sequence; an older event keeps the WorkLog fields').option('--if-match <etag>')
  .action(async (id: string, eventName: string, options: unknown) => {
    const ctx = cliCtx(); const raw = optionsRecord(options);
    const condition = workLogCondition(ctx, raw);
    if (!condition) return;
    const data = jsonObject(raw['data'], '--data');
    if (!data.ok) { emit(data, ctx.output, () => ''); return; }
    const flags = Object.fromEntries((['occurredAt', 'title', 'summary', 'state', 'endedAt'] as const).flatMap((key) => raw[key] === undefined ? [] : [[key, raw[key]]]));
    const input = parseArgs(workLogEventInputSchema, {
      sourceEventId: raw['sourceEventId'], eventName, ...noneToNull(flags, 'title', 'summary', 'endedAt'), ...(raw['data'] === undefined ? {} : { data: data.value }),
      ...(raw['localSequence'] === undefined ? {} : { localSequence: Number(raw['localSequence']) }),
    }, ctx.output);
    if (input) emit(await ctx.api.addWorkLogEvent(id, input, workLogCall(ctx, condition)), ctx.output,
      (result) => 'dryRun' in result ? preview(result) : `${result.duplicate ? 'duplicate' : 'recorded'}: ${result.event.eventName} [${result.event.sourceEventId}] on ${result.workLog.id}`);
  });
worklog.command('route <id> <project>').description('Route a WorkLog to a project (KEY or prj_), or none to unroute it')
  .option('--if-match <etag>')
  .action(async (id: string, projectValue: string, options: unknown) => {
    const ctx = cliCtx();
    const condition = workLogCondition(ctx, optionsRecord(options));
    if (!condition) return;
    const project = await workLogProject(ctx, projectValue);
    if (!project.ok) { emit(project, ctx.output, () => ''); return; }
    emit(await ctx.api.routeWorkLog(id, project.value ?? null, workLogCall(ctx, condition)), ctx.output, workLogWritten('routed'));
  });
worklog.command('link-thread <id> <url>').description('Link a WorkLog to its T3 Code thread (https://app.t3.codes/threads/<environment>/<thread>)')
  .option('--if-match <etag>')
  .action(async (id: string, url: string, options: unknown) => {
    const ctx = cliCtx();
    const condition = workLogCondition(ctx, optionsRecord(options));
    if (!condition) return;
    const input = parseArgs(workLogLinkThreadInputSchema, { url }, ctx.output);
    if (input) emit(await ctx.api.linkWorkLogThread(id, input.url, workLogCall(ctx, condition)), ctx.output, workLogWritten('linked'));
  });
worklog.command('open <id>').description('Open a WorkLog: its T3 thread in the browser, a local resume in a trusted directory, otherwise the command to copy')
  .option('--print', 'print the action instead of running it', false)
  .option('--platform <darwin|linux|win32>', 'platform whose URL opener to use (default: this one)')
  .option('--local-host <label>', 'host label of this machine (default: its hostname)')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx(); const raw = optionsRecord(options);
    const platform = parseArgs(openPlatformSchema, raw['platform'] ?? process.platform, ctx.output);
    if (!platform) return;
    const log = await ctx.api.getWorkLog(id);
    if (!log.ok) { emit(log, ctx.output, () => ''); return; }
    const localHost = z.string().optional().parse(raw['localHost']) ?? hostHeaders(hostname())['Taskoid-Host'] ?? 'localhost';
    emit(await runOpen(log.value.open, {
      localHost, platform, trustedRoots: localTrustedRoots(process.cwd()), realDirectory, print: raw['print'] === true, execute: spawnExecutor(ctx.output.json),
    }), ctx.output, describeOpen);
  });

const t3 = program.command('t3').description('T3 Code links: which T3 environment serves each host');
t3.command('map-host <host> <environment>').description('Map a host to its T3 environment (an id or any thread URL of that environment)')
  .action(async (host: string, environment: string) => {
    const ctx = cliCtx();
    const input = parseArgs(t3HostMappingPutInputSchema, { environmentId: parseT3ThreadUrl(environment)?.environmentId ?? environment }, ctx.output);
    if (input) emit(await ctx.api.mapT3Host(host, input.environmentId, { dryRun: ctx.dryRun }), ctx.output,
      (data) => 'dryRun' in data ? preview(data) : `mapped: ${data.mapping.host} -> ${data.mapping.environmentId}`);
  });
t3.command('host-mappings').description('List host to T3 environment mappings').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listT3HostMappings(), ctx.output, (data) =>
    data.items.length === 0 ? 'no host mappings' : data.items.map((mapping) => `${mapping.host}\t${mapping.environmentId}`).join('\n'));
});
t3.command('unmap-host <host>').description('Remove the T3 environment mapping of a host').action(async (host: string) => {
  const ctx = cliCtx();
  emit(await ctx.api.unmapT3Host(host, { dryRun: ctx.dryRun }), ctx.output,
    (data) => 'dryRun' in data ? preview(data) : `unmapped: ${data.mapping.host}`);
});

const localOutputSchema = z.object({ json: z.boolean(), quiet: z.boolean() });
const localOutput = (): OutputMode => localOutputSchema.parse(program.opts());

const resolutionLine = (resolution: RepoResolution): string => {
  switch (resolution.status) {
    case 'project': return `project ${resolution.projectId} in workspace ${resolution.workspaceId} (${resolution.configPath})`;
    case 'shared': return [`shared: ${String(resolution.candidates.length)} candidate(s), none picked (${resolution.configPath})`,
      ...resolution.candidates.map((route) => `  ${route.projectId}\t${route.label}`)].join('\n');
    case 'declined': return `declined on ${resolution.askedAt} (${resolution.configPath})`;
    case 'unmapped': return `unmapped: no ${TASKOID_JSON} for ${resolution.mainRepoRoot ?? resolution.cwd}`;
    case 'invalid': return `invalid ${resolution.configPath}`;
  }
};

const repo = program.command('repo').description('Repository mapping to Taskoid projects (.taskoid.json)');
repo.command('resolve').description('Resolve the .taskoid.json mapping for a directory; shared mode lists candidates and never picks one')
  .option('--cwd <dir>', 'directory to resolve from (default: the current directory)')
  .action((options: unknown) => {
    const output = localOutput();
    const input = parseArgs(z.object({ cwd: z.string().min(1).optional() }), optionsRecord(options), output);
    if (input === undefined) return;
    const directory = resolvePath(input.cwd ?? process.cwd());
    if (!isDirectory(directory)) {
      emit(err(validation(`--cwd is not a directory: ${directory}`)), output, () => '');
      return;
    }
    const resolution = resolveRepoConfig(directory);
    if (resolution.status === 'invalid') {
      const subject = resolution.reason === 'git' ? 'Unreadable git repository' : `Invalid ${TASKOID_JSON}`;
      emit(err(validation(`${subject}: ${resolution.configPath}`, { issues: resolution.issues })), output, () => '');
      return;
    }
    emit(ok(resolution), output, resolutionLine);
  });

const cliAuthMode = ({ profile, transport }: CliCtx): AuthMode => transport === null ? profile.authMode ?? 'better-auth' : 'broker';
const probeTimeout = ({ transport }: CliCtx): { timeoutMs?: number } => transport === null ? {} : { timeoutMs: BROKER_PROBE_TIMEOUT_MS };

const tokenExpiry = ({ profile, transport, oauth }: CliCtx): TokenExpiry => {
  if (transport !== null) return { kind: 'not_applicable', reason: 'ztab holds the token; this machine never sees it' };
  if (profile.authMode === 'tailscale-single-owner') return { kind: 'not_applicable', reason: 'Tailscale single-owner profiles carry no token' };
  const credentials = oauth?.credentials() ?? null;
  if (credentials !== null) return { kind: 'renewing', at: credentials.expiresAt };
  if (profile.token === null) return { kind: 'not_applicable', reason: 'no stored token: run `taskoid login`' };
  return { kind: 'not_applicable', reason: 'the server exposes no expiry for this session token' };
};

program.command('doctor').description('Check the origin, workspace, server, sign-in, token expiry and .taskoid.json; every failure names its fix')
  .option('--outbox-dir <path>', 'local hook outbox to inspect')
  .option('--server', 'also assert full server readiness: database and migrations', false)
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const input = parseArgs(outboxOption.extend({ server: z.boolean() }), optionsRecord(options), ctx.output);
    if (input === undefined) return;
    const report = await runDoctor({
      outboxDir: outboxPath(input.outboxDir),
      api: ctx.api, origin: ctx.origin, originSource: ctx.originSource, workspace: ctx.tenant, resolution: resolveRepoConfig(process.cwd()),
      authMode: cliAuthMode(ctx), server: input.server, tokenExpiry: tokenExpiry(ctx), now: new Date(), ...probeTimeout(ctx),
    });
    const result = doctorResult(report);
    if (!result.ok && !ctx.output.json) console.log(doctorLines(report));
    emit(result, ctx.output, doctorLines);
  });

program.command('schema [command...]').description('JSON Schema of a command\'s request, query and response from the OpenAPI contract (task.add or "task add")')
  .option('--list', 'list every command that has a schema', false)
  .option('--quick', 'with `task add`: the schema of `task add --quick` (task.add.quick)', false)
  .action((words: string[], options: unknown) => {
    const output = localOutput();
    const input = parseArgs(z.object({ list: z.boolean(), quick: z.boolean() }), optionsRecord(options), output);
    if (input === undefined) return;
    if (input.list) {
      emit(ok({ commands: listCommandSchemas(CLI_VERSION) }), output,
        (data) => data.commands.map((entry) => `${entry.command}\t${entry.method} ${entry.path}`).join('\n'));
      return;
    }
    emit(commandSchema(CLI_VERSION, input.quick ? [...words, 'quick'] : words), output, (schema) => JSON.stringify(schema, null, 2));
  });

const migrationLines = (report: MigrationReport): string => [
  ...report.items.flatMap((item) => [
    `${item.status}\t${item.write}\t${item.source} -> ${item.target}`,
    ...(item.status === 'invalid' ? [] : item.warnings.map((warning) => `  warning(${warning.code}) ${warning.path}: ${warning.message}`)),
    ...(item.status === 'duplicate' ? [`  same mapping as ${item.duplicateOf}${item.scope === 'repository' ? ' (another clone of the same repository)' : ''}`] : []),
    ...(item.status === 'conflict' ? [item.scope === 'target'
      ? (report.items.some((other) => other.target === item.target
        && (other.status === 'convert' || (other.status === 'duplicate' && other.scope === 'repository')))
        ? `  differs from ${item.conflictsWith.join(', ')}, which wins`
        : `  disagrees with ${item.conflictsWith.join(', ')}; nothing written`)
      : `  disagrees with ${item.conflictsWith.join(', ')} for the same repository; nothing written`] : []),
    ...(item.status === 'invalid' ? [`  ${item.error.message}`] : []),
  ]),
  `${report.write ? 'written' : 'dry run'}: ${Object.entries(report.counts).map(([key, value]) => `${key} ${String(value)}`).join(', ')}`,
].join('\n');

const migrateOptionsSchema = z.object({ projectMap: z.string().min(1).optional(), write: z.boolean() });
const migrateGlobalsSchema = z.object({
  workspace: z.string().optional(), tenant: z.string().optional(), origin: z.string().optional(), apiUrl: z.string().optional(), dryRun: z.boolean(),
});

const readProjectMap = (file: string): Result<TodoistProjectMap, AppError> => {
  let raw: unknown;
  try {
    if (!statSync(file).isFile()) return err(validation('--project-map must be a regular file'));
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return err(validation(`--project-map is not readable JSON: ${error instanceof Error ? error.message : String(error)}`));
  }
  const parsed = todoistProjectMapSchema.safeParse(raw);
  return parsed.success ? ok(parsed.data) : err(validation('--project-map must map Todoist project ids to Taskoid project ids', parsed.error.flatten()));
};

const migrate = program.command('migrate').description('One-off migrations into Taskoid');
migrate.command('todoist-json [paths...]')
  .description('Convert .claude/todoist.json files under the given paths (default: the current directory) into .taskoid.json; a dry run unless --write. Uses --workspace and --origin for the new files')
  .option('--project-map <file>', 'JSON object mapping Todoist project ids to Taskoid project ids')
  .option('--write', 'write each .taskoid.json (an existing one is never overwritten)', false)
  .action((paths: string[], options: unknown) => {
    const output = localOutput();
    const input = parseArgs(migrateOptionsSchema, optionsRecord(options), output);
    const globals = parseArgs(migrateGlobalsSchema, program.opts(), output);
    if (input === undefined || globals === undefined) return;
    const originValue = globals.origin ?? globals.apiUrl;
    const origin = originValue === undefined ? undefined : originSettingSchema.safeParse(originValue);
    if (origin !== undefined && !origin.success) {
      emit(err(validation('--origin must be a valid URL')), output, () => '');
      return;
    }
    const projectMap = input.projectMap === undefined ? undefined : readProjectMap(resolvePath(input.projectMap));
    if (projectMap !== undefined && !projectMap.ok) {
      emit(projectMap, output, () => '');
      return;
    }
    const roots = (paths.length === 0 ? [process.cwd()] : paths).map((path) => resolvePath(path));
    const missing = roots.filter((path) => {
      try {
        lstatSync(path);
        return false;
      } catch (error) {
        return error instanceof Error && 'code' in error && error.code === 'ENOENT';
      }
    });
    if (missing.length > 0) {
      emit(err(validation(`Path not found: ${missing.join(', ')}`)), output, () => '');
      return;
    }
    emit(ok(migrateTodoistJson(roots, {
      workspaceId: globals.workspace ?? globals.tenant,
      origin: origin?.data === undefined ? undefined : apiOrigin(origin.data),
      projectMap: projectMap?.value,
      write: input.write && !globals.dryRun,
    })), output, migrationLines);
  });

const syncOptions = outboxOption.extend({
  list: z.boolean().optional(), replay: digestSchema.optional(), confirmLog: workLogIdSchema.optional(), confirmUser: z.string().min(1).optional(),
});
program.command('sync').description('Flush eligible hooks or inspect and replay local deliveries')
  .option('--outbox-dir <path>', 'offline hook outbox directory')
  .option('--list', 'list local digests and delivery stages without sending')
  .option('--replay <digest>', 'retry one delivery; requires --origin and --workspace')
  .option('--confirm-user <userId>', 'confirm the recipient of a never-sent plan; requires scoped --replay')
  .option('--confirm-log <wl_id>', 'verify this WorkLog and deliver only the event; requires --replay')
  .action(async (options: unknown) => {
    const globals = parseArgs(globalOptionsSchema, program.opts(), program.opts<{ json: boolean }>().json);
    if (globals === undefined) return;
    const input = parseArgs(syncOptions, options, globals);
    if (input === undefined) return;
    const outboxDir = outboxPath(input.outboxDir);
    if (globals.dryRun || (input.list === true && input.replay !== undefined)
      || (input.replay === undefined && (input.confirmLog !== undefined || input.confirmUser !== undefined))
      || (input.confirmLog !== undefined && input.confirmUser !== undefined)) {
      emit(err(validation('Use sync --list for offline inspection, or --replay <digest> [--confirm-user <userId> | --confirm-log <wl_id>]')), globals, () => '');
      return;
    }
    if (input.replay === undefined && input.list !== true && (globals.origin || globals.workspace || globals.tenant || globals.apiUrl)) {
      emit(err(validation('Bare sync flushes all eligible destinations. Use --replay <digest> with --origin and --workspace for one delivery.')), globals, () => '');
      return;
    }
    try {
      if (input.list === true) {
        emit(ok(inspectOutbox(outboxDir)), globals, (data) => [outboxLine(data), ...data.items.map((item) =>
          `${item.id} ${item.createdAt} ${item.stage} ${item.reason ?? 'pending'}${item.status === null ? '' : ` HTTP ${String(item.status)}`}${item.next ? `\n  ${item.next}` : ''}`)].join('\n'));
        return;
      }
      const target = z.object({ origin: z.url().transform(apiOrigin), workspace: canonicalSlugSchema }).safeParse(globals);
      if (input.replay !== undefined && (!target.success || globals.apiUrl !== undefined || globals.tenant !== undefined)) {
        emit(err(validation('Replay requires explicit --origin <url> and --workspace <slug>')), globals, () => '');
        return;
      }
      const replay = input.replay !== undefined && target.success ? { ...target.data, id: input.replay, confirmLog: input.confirmLog, confirmUser: input.confirmUser } : undefined;
      const result = await flushHookQueue({ outboxDir, budgetMs: 15_000, replay }, {
        env: process.env, cwd: process.cwd(), hostname: hostname(), now: Date.now, loadConfig: readConfigQuietly, oauthFor: oauthSessionFor,
      });
      const { items, ...summary } = inspectOutbox(outboxDir);
      const skipped = result.skippedBroker === undefined ? undefined : {
        count: result.skippedBroker, reason: 'broker', action: 'Hook sync cannot use ztab or an invalid transport. Use an authorized direct profile for the original destination and run `taskoid sync` again.',
      };
      const notice = skipped === undefined ? '' : ` Skipped ${String(skipped.count)}: ${skipped.action}`;
      const data = { flushed: result.flushed, ...summary, ...(skipped ? { skipped } : {}) };
      const failure = result.failure ?? (replay === undefined && (summary.blocked > 0 || items.some((item) => item.reason !== null)) ? 'conflict' : undefined);
      if (failure !== undefined) emit(err(appError(failure, 'Hook delivery incomplete; inspect with `taskoid sync --list`' + notice, data)), globals, () => '');
      else emit(ok(data), globals, (value) => `flushed ${String(value.flushed)}; ${outboxLine(value)}${notice}`);
    } catch {
      emit(err(internal('Cannot access the local hook outbox')), globals, () => '');
    }
  });

let hookSupervisorEnabled = false;
export const enableHookSupervisor = (): void => { hookSupervisorEnabled = true; };
const hookOptionsSchema = z.object({ outboxDir: z.string().min(1).optional(), budgetMs: z.coerce.number().int().min(0).max(HOOK_DEFAULT_BUDGET_MS).optional() });
const hookGlobalsSchema = z.object({
  json: z.boolean().catch(false), workspace: z.string().optional().catch(undefined), tenant: z.string().optional().catch(undefined),
  origin: z.string().optional().catch(undefined), apiUrl: z.string().optional().catch(undefined),
}).catch({ json: false });

program.command('hook <harness> <event>')
  .description('Record an agent harness hook (claude-code, codex, antigravity) from its stdin payload; never blocks, queues offline and always exits 0')
  .option('--outbox-dir <path>', 'offline outbox directory (default: $TASKOID_OUTBOX_DIR, then $XDG_STATE_HOME/taskoid/outbox)')
  .option('--budget-ms <ms>', `time budget for the whole hook (default: ${String(HOOK_DEFAULT_BUDGET_MS)})`)
  .action(async (harness: string, event: string, options: unknown) => {
    const globals = hookGlobalsSchema.parse(program.opts());
    const input = hookOptionsSchema.safeParse(options);
    const invocation: HookInvocation = {
      harness, event, json: globals.json,
      outboxDir: input.success ? input.data.outboxDir : undefined,
      budgetMs: input.success ? input.data.budgetMs ?? HOOK_DEFAULT_BUDGET_MS : HOOK_DEFAULT_BUDGET_MS,
      origin: globals.origin, apiUrl: globals.apiUrl, workspace: globals.workspace, tenant: globals.tenant,
    };
    if (hookSupervisorEnabled && process.env[HOOK_INNER_ENV] !== '1') {
      superviseHookInvocation(invocation);
      return;
    }
    await runHookInvocation(invocation);
  });

const initCodexOptionsSchema = z.object({ codexHome: z.string().min(1).optional(), projectDir: z.string().min(1).optional() });
program.command('init').description('Set up an agent harness to record its sessions in Taskoid').command('codex')
  .description('Install the Taskoid hooks, MCP server, AGENTS.md snippet and skill for Codex; re-running changes nothing')
  .option('--codex-home <path>', 'Codex home directory (default: $CODEX_HOME, then ~/.codex)')
  .option('--project-dir <path>', 'project that gets AGENTS.md and .agents/skills/taskoid (default: the current directory)')
  .action((options: unknown) => {
    const output = localOutput();
    const input = parseArgs(initCodexOptionsSchema, optionsRecord(options), output);
    if (input === undefined) return;
    emit(initCodex({
      codexHome: resolvePath(input.codexHome ?? defaultCodexHome(process.env, homedir())),
      projectDir: resolvePath(input.projectDir ?? process.cwd()),
      dryRun: program.opts<{ dryRun: boolean }>().dryRun,
    }), output, initCodexLines);
  });

const rawArgsSchema = z.object({ rawArgs: z.array(z.string()) });
program.command('wrap [command...]')
  .description('Run an agent command (e.g. `taskoid wrap -- codex exec --json …`) with its I/O untouched and record its session from the JSONL events on stdout; exits with the command\'s exit code')
  .option('--outbox-dir <path>', 'offline outbox directory (default: $TASKOID_OUTBOX_DIR, then $XDG_STATE_HOME/taskoid/outbox)')
  .action(async (command: string[], options: unknown) => {
    const output = localOutput();
    const rawArgs = rawArgsSchema.safeParse(program).data?.rawArgs ?? [];
    const [executable, ...args] = command;
    if (executable === undefined || rawArgs.at(-(command.length + 1)) !== '--') {
      emit(err(validation('Put the command after --, e.g. taskoid wrap -- codex exec --json "…"; nothing was run')), output, () => '');
      return;
    }
    const globals = hookGlobalsSchema.parse(program.opts());
    const input = hookOptionsSchema.safeParse(options);
    const outboxDir = input.success && input.data.outboxDir !== undefined ? resolvePath(input.data.outboxDir) : defaultOutboxDir(process.env, homedir());
    process.exitCode = await runWrap({
      command: executable, args, outboxDir, budgetMs: HOOK_DEFAULT_BUDGET_MS,
      origin: globals.origin ?? globals.apiUrl, workspace: globals.workspace ?? globals.tenant,
    }, {
      env: process.env, cwd: process.cwd(), hostname: hostname(), now: Date.now, monotonic: () => performance.now(),
      loadConfig: readConfigQuietly, stdout: process.stdout, stderr: process.stderr,
    });
  });

const isMissing = (error: unknown) => error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

const unlessMissing = async <T>(read: () => Promise<T>): Promise<T | null> => {
  try {
    return await read();
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
};

const GIT_ENV_OVERRIDES = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_CEILING_DIRECTORIES', 'GIT_CONFIG']);

const gitEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !GIT_ENV_OVERRIDES.has(key) && !key.startsWith('GIT_CONFIG_')));

const listWorktrees = (directory: string) => new Promise<string | null>((resolve) => {
  execFile('git', ['worktree', 'list', '--porcelain'], { cwd: directory, env: gitEnv(), encoding: 'utf8', timeout: 2_000 }, (error, stdout) => {
    resolve(error === null ? stdout : null);
  });
});

const gitTopLevel = (directory: string) => new Promise<string | null>((resolve) => {
  execFile('git', ['rev-parse', '--path-format=absolute', '--show-toplevel'], { cwd: directory, env: gitEnv(), encoding: 'utf8', timeout: 2_000 }, (error, stdout) => {
    const top = stdout.replace(/\r?\n$/, '');
    resolve(error === null && top !== '' ? top : null);
  });
});

const repoFs: RepoFs = {
  realpath: (path) => unlessMissing(() => realpath(path)),
  lstat: (path) => unlessMissing(async () => {
    const stats = await lstat(path);
    return stats.isFile() ? 'file' : stats.isDirectory() ? 'directory' : 'other';
  }),
  readText: (path) => readFile(path, 'utf8'),
  listWorktrees,
  gitTopLevel,
};

const writeStdout = (line: string) => new Promise<void>((resolve) => {
  const { stdout } = process;
  if (stdout.destroyed || stdout.write(line)) {
    resolve();
    return;
  }
  const settle = () => {
    stdout.off('drain', settle).off('close', settle).off('error', settle);
    resolve();
  };
  stdout.on('drain', settle).on('close', settle).on('error', settle);
});

const releaseStdio = () => {
  process.stdin.destroy();
  process.stdout.destroy();
};

const writeStderr = (text: string, timeoutMs: number) => new Promise<void>((resolve) => {
  const { stderr } = process;
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    stderr.off('error', done);
    resolve();
  };
  const timer = setTimeout(done, timeoutMs);
  stderr.once('error', done);
  try {
    stderr.write(text, (error) => {
      if (!error) done();
    });
  } catch {
    done();
  }
});

const MCP_EXIT_FLUSH_TIMEOUT_MS = 1_000;

const flushPendingSaves = async (sessions: ReadonlySet<OAuthSession>): Promise<void> => {
  if (sessions.size === 0) return;
  const deadline = AbortSignal.timeout(MCP_EXIT_FLUSH_TIMEOUT_MS);
  await Promise.allSettled([...sessions].map((session) => session.flushPendingSave(deadline)));
};

const exitAfterOverflow = async (
  inflightRefreshes: ReadonlySet<Promise<void>>,
  oauthSessions: ReadonlySet<OAuthSession>,
): Promise<never> => {
  await writeStderr('taskoid mcp: replies backed up behind a stdout nobody reads; shutting down\n', 200);
  while (inflightRefreshes.size > 0) {
    await Promise.allSettled([...inflightRefreshes]);
  }
  await flushPendingSaves(oauthSessions);
  process.exit(EXIT_CODE_BY_ERROR_CODE.unavailable);
};

const mcpConnection = (
  globals: GlobalOptions,
  env: NodeJS.ProcessEnv,
  onInflight: (done: Promise<void>) => void,
  onSession: (session: OAuthSession) => void,
): Result<McpApi, AppError> => {
  let config: CliConfig;
  try {
    config = loadConfig({ persistMigration: false });
  } catch (error) {
    return err(validation(error instanceof Error ? error.message : String(error)));
  }
  const settings = resolveSettings(config, globals, env, process.cwd());
  if (!settings.ok) return settings;
  const { profile, tenant, apiUrl } = settings.value;
  const native = profile.authMode === 'tailscale-single-owner';
  const host = hostHeaders(hostname());
  const attribution = native ? tailscaleAttribution(globals, env, host['Taskoid-Host']) : ok(undefined);
  if (!attribution.ok) return attribution;
  const broker = transportOf(settings.value, config, env);
  if (!broker.ok) return broker;
  const throughBroker = broker.value !== null;
  const transport = resilientFetch(broker.value === null ? undefined : createZtabFetch(broker.value));
  const oauth = throughBroker ? null : oauthSessionFor(profile, settings.value.origin, transport, onInflight);
  if (oauth !== null) onSession(oauth);
  return ok(createMcpApi({
    baseUrl: apiUrl,
    fetchImpl: oauth === null ? transport : oauthFetch(oauth, transport),
    ...(attribution.value === undefined ? {} : { writeAttribution: attribution.value }),
    headers: () => ({
      'Taskoid-Source': 'mcp', ...(native ? {} : host),
      ...(!native && !throughBroker && profile.token ? { authorization: `Bearer ${profile.token}` } : {}),
      ...(tenant ? { [TENANT_HEADER]: tenant } : {}),
    }),
  }));
};

program.command('mcp').description('Serve the Taskoid MCP tools over stdio (newline-delimited JSON-RPC)').action(async () => {
  const globals = globalOptionsSchema.safeParse(program.opts());
  const env = process.env;
  const inflightRefreshes = new Set<Promise<void>>();
  const oauthSessions = new Set<OAuthSession>();
  const trackRefresh = (done: Promise<void>): void => {
    inflightRefreshes.add(done);
    void done.finally(() => {
      inflightRefreshes.delete(done);
    });
  };
  const trackSession = (session: OAuthSession): void => {
    oauthSessions.add(session);
  };
  const server = createMcpServer({
    connect: async () => globals.success ? mcpConnection(globals.data, env, trackRefresh, trackSession) : err(validation('Invalid CLI arguments', z.treeifyError(globals.error))),
    resolveRepoConfig: (cwd) => findRepoConfig(cwd ?? process.cwd(), repoFs),
    workLogId: () => env['TASKOID_WORKLOG_ID'],
    serverInfo: { name: 'taskoid', version: CLI_VERSION },
  });
  const stdio = { released: false };
  await runStdio(server, {
    input: process.stdin,
    write: writeStdout,
    close: () => {
      stdio.released = true;
      releaseStdio();
    },
  });
  if (stdio.released) await exitAfterOverflow(inflightRefreshes, oauthSessions);
  while (inflightRefreshes.size > 0) {
    await Promise.allSettled([...inflightRefreshes]);
  }
  await flushPendingSaves(oauthSessions);
});

const leafPaths = (command: Command): string[] =>
  command.commands.flatMap((child) => child.commands.length === 0 ? [commandPath(child)] : leafPaths(child));
const unregisteredPreviews = [...PREVIEWABLE_COMMANDS].filter((path) => !leafPaths(program).includes(path));
if (unregisteredPreviews.length > 0) throw new Error(`taskoid: previewable commands are not registered: ${unregisteredPreviews.join(', ')}`);
