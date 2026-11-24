import { taskCliUpdate } from './task-input.js';
import { newLabelSchema, labelUpdateSchema } from '@taskoid/domain';
import { tasksFilterSchema, trashQuerySchema, taskBulkEnvelopeSchema } from '@taskoid/contract';
import { projectsListQuerySchema, projectChildrenQuerySchema, projectCreateInputSchema, projectUpdateInputSchema, statusCreateInputSchema, statusUpdateInputSchema, statusDeleteInputSchema, sectionCreateInputSchema, sectionUpdateInputSchema, emptyProjectInputSchema } from '@taskoid/contract';
import { workspaceUpdateSchema } from '@taskoid/domain';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { Command, CommanderError } from 'commander';
import { z } from 'zod';

import { createCliAuthAdapter, followMagicLink } from '@taskoid/auth-client';
import type { AuthClientPort } from '@taskoid/client';
import { collectPages, createApiClient, type ApiClient } from '@taskoid/client';
import {
  idempotencyKeySchema,
  auditQuerySchema,
  TENANT_HEADER,
  cardCreateInputSchema,
  cardMoveInputSchema,
  memberEnsureInputSchema,
  memberRemoveInputSchema,
  memberUpdateInputSchema,
  staffGrantInputSchema,
  staffRevokeInputSchema,
  tenantCreateInputSchema,
  todoCreateInputSchema,
  taskCreateInputSchema, taskIntentInputSchema, ifMatchSchema,
} from '@taskoid/contract';
import {
  boardIdSchema,
  canonicalSlugSchema,
  domainAddInputSchema,
  err,
  internal,
  normalizeSlug,
  notFound,
  ok,
  validation,
  type BoardId,
} from '@taskoid/domain';

import {
  apiOrigin,
  loadConfig,
  resolveCliConfig,
  saveConfig,
  updateOriginProfile,
  type CliConfig,
  type CliOriginSource,
  type CliProfile,
} from './config.js';
import { hostHeaders } from './host-label.js';
import { emit } from './output.js';
import { CLI_VERSION } from './version.js';

const program = new Command('taskoid')
  .description('Reference client for the taskoid API — the agent feedback loop')
  .option('--idempotency-key <key>', 'retry a v1 write with this key')
  .option('--json', 'machine-readable JSON output', false)
  .option('--api-url <url>', 'API base URL (overrides config)')
  .option('--tenant <slug>', 'tenant slug for this invocation (overrides config)')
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
  /** A no-session client for the public surface: carries neither token nor tenant. */
  publicApi: ApiClient;
  auth: AuthClientPort;
  apiUrl: string;
  origin: string;
  originSource: CliOriginSource;
  profile: CliProfile;
  tenant: string | null;
  json: boolean;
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

// Merged global options (Commander parses them onto the root program). They flow
// straight into transport, so they are zod-parsed like every other boundary:
// --api-url must be a URL, --tenant a slug, before any client is constructed.
const globalOptionsSchema = z.object({
  json: z.boolean(),
  idempotencyKey: idempotencyKeySchema.optional(),
  apiUrl: z.url('--api-url must be a valid URL').optional(),
  tenant: canonicalSlugSchema.optional(),
});
const cliEnvSchema = z.object({
  TASKOID_API_URL: z.url('TASKOID_API_URL must be a valid URL').optional(),
  TASKOID_TENANT: canonicalSlugSchema.optional(),
});
const originUseArgsSchema = z.object({
  url: z.url('origin URL must be a valid URL'),
});

/**
 * Thrown by cliCtx after it has already emitted a `validation` envelope for a
 * bad global option, so the top-level catch stays silent (no second envelope).
 */
class CliBail extends Error {}

/**
 * Parse Commander-collected args/options through a domain/contract schema at
 * the CLI boundary (architecture: zod-parse every boundary). On failure it
 * emits one `validation` envelope (exit 2) and returns undefined so the action
 * bails without ever calling the API.
 */
const parseArgs = <T>(schema: z.ZodType<T>, value: unknown, json: boolean): T | undefined => {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  emit(err(validation('Invalid CLI arguments', result.error.flatten())), json, () => '');
  return undefined;
};

const cliCtx = (): CliCtx => {
  const config = loadConfig();
  const rawGlobals = program.opts<{ json: boolean; apiUrl?: string; tenant?: string }>();
  const globals = parseArgs(globalOptionsSchema, rawGlobals, rawGlobals.json);
  if (globals === undefined) throw new CliBail();
  const env = parseArgs(cliEnvSchema, process.env, globals.json);
  if (env === undefined) throw new CliBail();
  const resolved = resolveCliConfig({
    config,
    cwd: process.cwd(),
    env,
    ...(globals.apiUrl === undefined ? {} : { apiUrl: globals.apiUrl }),
    ...(globals.tenant === undefined ? {} : { tenant: globals.tenant }),
  });
  const { apiUrl, origin, originSource, profile, tenant } = resolved;
  const idempotencyKey = globals.idempotencyKey ?? randomUUID();
  const api = createApiClient({
    baseUrl: apiUrl,
    headers: () => ({
      'Idempotency-Key': idempotencyKey, 'Taskoid-Source': 'cli', ...hostHeaders(hostname()),
      ...(profile.token ? { authorization: `Bearer ${profile.token}` } : {}),
      ...(tenant ? { [TENANT_HEADER]: tenant } : {}),
    }),
  });
  const auth = createCliAuthAdapter(
    apiUrl,
    (token) => {
      saveConfig(updateOriginProfile(config, origin, { token }, originSource !== 'repo'));
    },
    () => profile.token,
  );
  const publicApi = createApiClient({ baseUrl: apiUrl, headers: () => ({}) });
  return {
    config,
    api,
    publicApi,
    auth,
    apiUrl,
    origin,
    originSource,
    profile,
    tenant,
    json: globals.json,
  };
};

const saveActiveProfile = (ctx: CliCtx, patch: Partial<CliProfile>): void => {
  saveConfig(
    updateOriginProfile(ctx.config, ctx.origin, patch, ctx.originSource !== 'repo'),
  );
};

program.command('version').description('This CLI build identity').action(() => {
  const ctx = cliCtx();
  emit(ok({ name: 'taskoid', version: CLI_VERSION }), ctx.json, (v) => `${v.name}/${v.version}`);
});

program.command('health').description('API and database status').action(async () => {
  const ctx = cliCtx();
  emit(
    await ctx.api.health(),
    ctx.json,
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
    const ctx = cliCtx();
    const input = parseArgs(registerArgsSchema, options, ctx.json);
    if (input === undefined) return;
    const result = await ctx.auth.signUp(input);
    if (result.ok && result.value.token) {
      saveActiveProfile(ctx, { token: result.value.token });
    }
    emit(result, ctx.json, () => `registered and signed in as ${input.email}`);
  });

program
  .command('login')
  .description('Sign in and store the session token')
  .requiredOption('--email <email>')
  .requiredOption('--password <password>')
  .action(async (options: { email: string; password: string }) => {
    const ctx = cliCtx();
    const input = parseArgs(loginArgsSchema, options, ctx.json);
    if (input === undefined) return;
    const result = await ctx.auth.signIn(input);
    if (result.ok) {
      if (!result.value.token) {
        emit(err(internal('Server did not return a session token')), ctx.json, () => '');
        return;
      }
      saveActiveProfile(ctx, { token: result.value.token });
    }
    emit(result, ctx.json, () => `signed in as ${input.email}`);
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
    const ctx = cliCtx();
    const input = parseArgs(magicLinkArgsSchema, { email: options.email }, ctx.json);
    if (input === undefined) return;

    if (options.link === undefined) {
      const requested = await ctx.auth.requestMagicLink({ email: input.email, callbackURL: ctx.apiUrl });
      emit(
        requested.ok ? ok({ requested: true, email: input.email }) : requested,
        ctx.json,
        () => `magic link requested for ${input.email} — open it from your inbox (dev/CI: Mailpit)`,
      );
      return;
    }

    const followed = await followMagicLink(options.link);
    if (!followed.ok) {
      emit(followed, ctx.json, () => '');
      return;
    }
    if (!followed.value.token) {
      emit(err(internal('Magic link did not yield a session token')), ctx.json, () => '');
      return;
    }
    saveActiveProfile(ctx, { token: followed.value.token });
    emit(ok({ signedIn: true, email: input.email }), ctx.json, () => `signed in as ${input.email} via magic link`);
  });

const account = program.command('account').description('Manage the signed-in account');

account
  .command('change-password')
  .description('Change the account password')
  .requiredOption('--current-password <password>')
  .requiredOption('--new-password <password>')
  .option('--sign-out-other-sessions', 'invalidate every other active session', false)
  .action(async (options: { currentPassword: string; newPassword: string; signOutOtherSessions: boolean }) => {
    const ctx = cliCtx();
    const input = parseArgs(changePasswordArgsSchema, options, ctx.json);
    if (input === undefined) return;
    const result = await ctx.auth.changePassword({
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
      revokeOtherSessions: input.signOutOtherSessions,
    });
    emit(
      result.ok
        ? ok({ changed: true, revokedOtherSessions: input.signOutOtherSessions })
        : result,
      ctx.json,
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
    const ctx = cliCtx();
    const input = parseArgs(passwordResetArgsSchema, options, ctx.json);
    if (input === undefined) return;
    const result = await ctx.auth.requestPasswordReset({
      email: input.email,
      redirectTo: new URL('/reset-password', ctx.apiUrl).toString(),
    });
    emit(
      result.ok ? ok({ requested: true, email: input.email }) : result,
      ctx.json,
      () =>
        `password-reset link requested for ${input.email} — if that account exists, open the link from your inbox (dev/CI: Mailpit)`,
    );
  });

program.command('logout').description('Drop the stored session token').action(async () => {
  const ctx = cliCtx();
  // Revoke the session server-side FIRST (the CLI is bearer-authenticated, so a
  // local-only clear leaves the session valid), then drop the stored token.
  const signedOut = await ctx.auth.signOut();
  saveActiveProfile(ctx, { token: null });
  emit(signedOut.ok ? ok({ loggedOut: true }) : signedOut, ctx.json, () => 'signed out');
});

program.command('whoami').description('Current user and active tenant').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.me(), ctx.json, (me) =>
    me.tenant
      ? `${me.email} @ ${me.tenant.name} (${me.tenant.slug}, staff: ${me.tenant.staffRole ?? 'none'})`
      : `${me.email} (no tenant selected)`,
  );
});

program.command('me').description('Current workspace, actor and Inbox').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.currentMe(), ctx.json, (me) => `${me.email} @ ${me.workspace.name} (${me.workspace.id})`);
});
const workspace = program.command('workspace').description('Current workspace settings');
workspace.command('show').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.workspace(), ctx.json, (value) => `${value.name} (${value.id})`);
});
workspace.command('update').option('--name <name>').option('--timezone <timezone>')
  .option('--week-start <day>').option('--locale <locale>')
  .action(async (options: { name?: string; timezone?: string; weekStart?: string; locale?: string }) => {
    const ctx = cliCtx();
    const input = parseArgs(workspaceUpdateSchema, { ...options, ...(options.weekStart === undefined ? {} : { weekStart: Number(options.weekStart) }) }, ctx.json);
    if (!input) return;
    emit(await ctx.api.updateWorkspace(input), ctx.json, (value) => 'dryRun' in value ? 'preview' : `${value.name} (${value.locale})`);
  });

const tenant = program.command('tenant').description('Tenant staff access');

tenant.command('list').description('Tenants you administer').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listTenants(), ctx.json, (data) =>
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
    const input = parseArgs(tenantCreateInputSchema, { slug, name }, ctx.json);
    if (input === undefined) return;
    emit(await ctx.api.createTenant(input), ctx.json, (data) =>
      `created tenant: ${data.tenant.name} (${data.tenant.slug})`,
    );
  });

tenant
  .command('switch <slug>')
  .description('Set the active tenant for subsequent commands')
  .action(async (slugArg: string) => {
    const ctx = cliCtx();
    const input = parseArgs(tenantSwitchArgsSchema, { slug: slugArg }, ctx.json);
    if (input === undefined) return;
    const { slug } = input;
    const tenants = await ctx.api.listTenants();
    if (!tenants.ok) {
      emit(tenants, ctx.json, () => '');
      return;
    }
    const membership = tenants.value.tenants.find((m) => m.tenant.slug === slug);
    if (!membership) {
      emit(
        err(notFound(`You do not administer any tenant with slug "${slug}"`)),
        ctx.json,
        () => '',
      );
      return;
    }
    saveActiveProfile(ctx, { tenant: slug });
    emit(ok(membership), ctx.json, (m) => `active tenant: ${m.tenant.name} (${m.tenant.slug})`);
  });

const origin = program.command('origin').description('API-origin profiles');

origin.command('list').description('List configured API origins').action(() => {
  const ctx = cliCtx();
  const origins = Object.entries(ctx.config.profiles)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([profileOrigin, profile]) => ({
      origin: profileOrigin,
      current: profileOrigin === ctx.config.currentOrigin,
      hasToken: profile.token !== null,
      tenant: profile.tenant,
    }));
  emit(ok({ origins }), ctx.json, (data) =>
    data.origins.length === 0
      ? 'no configured origins'
      : data.origins
          .map(
            (entry) =>
              `${entry.current ? '*' : ' '} ${entry.origin}\ttoken=${entry.hasToken ? 'present' : 'absent'}${
                entry.tenant === null ? '' : `\ttenant=${entry.tenant}`
              }`,
          )
          .join('\n'),
  );
});

origin
  .command('use <url>')
  .description('Select an API origin without making a network call')
  .action((url: string) => {
    const ctx = cliCtx();
    const input = parseArgs(originUseArgsSchema, { url }, ctx.json);
    if (input === undefined) return;
    const selectedOrigin = apiOrigin(input.url);
    saveConfig(updateOriginProfile(ctx.config, selectedOrigin, {}, true));
    emit(ok({ origin: selectedOrigin }), ctx.json, (data) => `active origin: ${data.origin}`);
  });

const todo = program.command('todo').description('Todos in the active tenant');

todo.command('list').description('List todos').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listTodos(), ctx.json, (data) =>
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
    const input = parseArgs(todoCreateInputSchema, { title: titleWords.join(' ') }, ctx.json);
    if (input === undefined) return;
    emit(await ctx.api.addTodo(input), ctx.json, (data) =>
      `added: ${data.todo.title} (${data.todo.id.slice(0, 8)})`,
    );
  });

const auditListArgsSchema = auditQuerySchema.extend({ all: z.boolean() });

const audit = program.command('audit').description('Workspace audit log');
audit.command('list').option('--cursor <cursor>').option('--limit <limit>', 'page size', '50')
  .option('--all', 'follow nextCursor and list every page', false)
  .action(async (options: { cursor?: string; limit: string; all: boolean }) => {
    const ctx = cliCtx();
    const input = parseArgs(auditListArgsSchema, options, ctx.json);
    if (!input) return;
    const { all, ...query } = input;
    const result = all
      ? await collectPages((cursor) => ctx.api.listAudit({ ...query, ...(cursor === undefined ? {} : { cursor }) }))
      : await ctx.api.listAudit(query);
    emit(result, ctx.json, (data) => [
      ...(data.items.length === 0 ? ['no audit events'] : data.items.map((event) => event.seq + ' ' + event.action + ' ' + event.entityId)),
      ...(data.nextCursor === null ? [] : ['more: taskoid audit list --cursor ' + data.nextCursor]),
    ].join('\n'));
  });

audit.command('revert <audId>').description('Restore the values an audit event replaced').option('--dry-run')
  .action(async (id: string, options: { dryRun?: boolean }) => {
    const ctx = cliCtx();
    emit(await ctx.api.revertAudit(id, options.dryRun === true), ctx.json, (data) => 'dryRun' in data ? JSON.stringify(data) : `reverted: ${data.revertedEventId} (${data.entityType} ${data.entity.id})`);
  });

const trashListArgsSchema = trashQuerySchema.omit({ entityType: true }).extend({ type: trashQuerySchema.shape.entityType, all: z.boolean() });
program.command('trash').description('Deleted tasks, projects and labels (kept 30 days)')
  .command('list').option('--type <task|project|label>').option('--cursor <cursor>').option('--limit <n>').option('--all', 'follow every page', false)
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const input = parseArgs(trashListArgsSchema, options, ctx.json);
    if (!input) return;
    const { all, type, ...page } = input;
    const query = { ...page, ...(type === undefined ? {} : { entityType: type }) };
    const result = all ? await collectPages((cursor) => ctx.api.listTrash({ ...query, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.listTrash(query);
    emit(result, ctx.json, (data) => [
      ...(data.items.length === 0 ? ['trash is empty'] : data.items.map((item) => `- ${item.entityType} ${item.ref ?? item.name} ${item.name} (${item.id}) deleted ${item.deletedAt}`)),
      ...(data.nextCursor === null ? [] : ['more: taskoid trash list --cursor ' + data.nextCursor]),
    ].join('\n'));
  });

const project = program.command('project');
project.command('list').option('--all', 'follow every page').option('--include-archived').option('--cursor <cursor>').option('--limit <n>')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { all, ...query } = raw;
    const input = parseArgs(projectsListQuerySchema, { ...query, ...(query['includeArchived'] ? { includeArchived: 'true' } : {}) }, ctx.json);
    if (input) {
      const result = all === true ? await collectPages((cursor) => ctx.api.projects({ ...input, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.projects(input);
      emit(result, ctx.json, (value) => JSON.stringify(value));
    }
  });
project.command('show <id>').action(async (id: string) => {
  const ctx = cliCtx(); emit(await ctx.api.projectGet(id), ctx.json, (value) => JSON.stringify(value));
});
project.command('add').option('--key <value>').option('--name <value>').option('--description <value>').option('--color <value>').option('--icon <value>', 'symbol name, or none').option('--sensitivity <value>').option('--parent-id <value>', 'project id, or none for a root project').option('--estimate-scheme <value>').option('--dry-run')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(projectCreateInputSchema, { ...fields, ...(fields['parentId'] === 'none' ? { parentId: null } : {}), ...(fields['icon'] === 'none' ? { icon: null } : {}) }, ctx.json);
    if (input) emit(await ctx.api.projectCreate(input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
project.command('update <id>').option('--key <value>').option('--name <value>').option('--description <value>').option('--color <value>').option('--icon <value>', 'symbol name, or none').option('--sensitivity <value>').option('--parent-id <value>', 'project id, or none for a root project').option('--estimate-scheme <value>').option('--dry-run')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(projectUpdateInputSchema, { ...fields, ...(fields['parentId'] === 'none' ? { parentId: null } : {}), ...(fields['icon'] === 'none' ? { icon: null } : {}) }, ctx.json);
    if (input) emit(await ctx.api.projectUpdate(id, input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
project.command('delete <id>').option('--dry-run')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(emptyProjectInputSchema, fields, ctx.json);
    if (input) emit(await ctx.api.projectDelete(id, input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
project.command('archive <id>').option('--dry-run')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(emptyProjectInputSchema, fields, ctx.json);
    if (input) emit(await ctx.api.projectArchive(id, input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
project.command('restore <id>').option('--dry-run')
  .action(async (id: string, options: { dryRun?: boolean }) => {
    const ctx = cliCtx();
    emit(await ctx.api.projectRestore(id, options.dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
project.command('unarchive <id>').option('--dry-run')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(emptyProjectInputSchema, fields, ctx.json);
    if (input) emit(await ctx.api.projectUnarchive(id, input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });

const status = program.command('status');
status.command('list').option('--all', 'follow every page').requiredOption('--project-id <id>').option('--include-archived').option('--cursor <cursor>').option('--limit <n>')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { all, ...query } = raw;
    const input = parseArgs(projectChildrenQuerySchema, { ...query, ...(query['includeArchived'] ? { includeArchived: 'true' } : {}) }, ctx.json);
    if (input) {
      const result = all === true ? await collectPages((cursor) => ctx.api.statuses({ ...input, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.statuses(input);
      emit(result, ctx.json, (value) => JSON.stringify(value));
    }
  });
status.command('show <id>').action(async (id: string) => {
  const ctx = cliCtx(); emit(await ctx.api.statusGet(id), ctx.json, (value) => JSON.stringify(value));
});
status.command('add').option('--project-id <value>').option('--name <value>').option('--category <value>').option('--color <value>').option('--is-default').option('--dry-run')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(statusCreateInputSchema, fields, ctx.json);
    if (input) emit(await ctx.api.statusCreate(input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
status.command('update <id>').option('--name <value>').option('--color <value>').option('--before <value>').option('--after <value>').option('--is-default').option('--archived').option('--no-archived').option('--dry-run')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const { before, after, ...changes } = fields;
    const input = parseArgs(statusUpdateInputSchema, { ...changes, ...(before === undefined && after === undefined ? {} : { position: { before, after } }) }, ctx.json);
    if (input) emit(await ctx.api.statusUpdate(id, input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
status.command('delete <id>').option('--replacement-status-id <value>').option('--dry-run')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(statusDeleteInputSchema, fields, ctx.json);
    if (input) emit(await ctx.api.statusDelete(id, input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });

const section = program.command('section');
section.command('list').option('--all', 'follow every page').requiredOption('--project-id <id>').option('--include-archived').option('--cursor <cursor>').option('--limit <n>')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { all, ...query } = raw;
    const input = parseArgs(projectChildrenQuerySchema, { ...query, ...(query['includeArchived'] ? { includeArchived: 'true' } : {}) }, ctx.json);
    if (input) {
      const result = all === true ? await collectPages((cursor) => ctx.api.sections({ ...input, ...(cursor === undefined ? {} : { cursor }) })) : await ctx.api.sections(input);
      emit(result, ctx.json, (value) => JSON.stringify(value));
    }
  });
section.command('show <id>').action(async (id: string) => {
  const ctx = cliCtx(); emit(await ctx.api.sectionGet(id), ctx.json, (value) => JSON.stringify(value));
});
section.command('add').option('--project-id <value>').option('--name <value>').option('--dry-run')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(sectionCreateInputSchema, fields, ctx.json);
    if (input) emit(await ctx.api.sectionCreate(input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
section.command('update <id>').option('--name <value>').option('--before <value>').option('--after <value>').option('--dry-run')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const { before, after, ...changes } = fields;
    const input = parseArgs(sectionUpdateInputSchema, { ...changes, ...(before === undefined && after === undefined ? {} : { position: { before, after } }) }, ctx.json);
    if (input) emit(await ctx.api.sectionUpdate(id, input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
section.command('delete <id>').option('--dry-run')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(emptyProjectInputSchema, fields, ctx.json);
    if (input) emit(await ctx.api.sectionDelete(id, input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });
section.command('archive <id>').option('--dry-run')
  .action(async (id: string, options: unknown) => {
    const ctx = cliCtx();
    const raw = z.record(z.string(), z.unknown()).parse(options);
    const { dryRun, ...fields } = raw;
    const input = parseArgs(emptyProjectInputSchema, fields, ctx.json);
    if (input) emit(await ctx.api.sectionArchive(id, input, dryRun === true), ctx.json, (value) => JSON.stringify(value));
  });

const task = program.command('task').description('Tasks in the active tenant');

const resolveTaskProject = async (api: ApiClient, value: string | undefined, includeArchived = false) => {
  if (!value || value.startsWith('prj_')) return ok(value);
  const projects = await collectPages((cursor) => api.projects({ ...(cursor ? { cursor } : {}), ...(includeArchived ? { includeArchived: 'true' } : {}) }));
  if (!projects.ok) return projects;
  const project = projects.value.items.find((p) => p.key === value.toUpperCase());
  return project ? ok(project.id) : err(validation('Project key not found'));
};

task.command('list').description('List tasks, one page at a time')
  .option('--cursor <cursor>').option('--limit <n>').option('--all', 'follow all pages', false)
  .option('--project <KEY|prj_>').option('--status <sts_>').option('--label <lbl_>')
  .action(async (options: unknown) => {
    const ctx = cliCtx();
    const raw = parseArgs(z.object({ cursor: z.string().optional(), limit: z.string().optional(), all: z.boolean(), project: z.string().optional(), status: z.string().optional(), label: z.string().optional() }).strict(), options, ctx.json);
    if (!raw) return;
    const project = await resolveTaskProject(ctx.api, raw.project, true);
    if (!project.ok) { emit(project, ctx.json, () => ''); return; }
    const query = parseArgs(tasksFilterSchema, { cursor: raw.cursor, limit: raw.limit, projectId: project.value, statusId: raw.status, labelId: raw.label }, ctx.json);
    if (!query) return;
    const result = raw.all ? await collectPages((cursor) => ctx.api.listTasks({ ...query, ...(cursor ? { cursor } : {}) })) : await ctx.api.listTasks(query);
    emit(result, ctx.json, (data) => [
      ...(data.items.length === 0 ? ['no tasks'] : data.items.map((t) => `- ${t.ref} ${t.title} (${t.id})`)),
      ...(data.nextCursor === null ? [] : [['more: taskoid task list', ...(query.projectId ? ['--project', query.projectId] : []), ...(query.statusId ? ['--status', query.statusId] : []), ...(query.labelId ? ['--label', query.labelId] : []), ...(query.limit ? ['--limit', String(query.limit)] : []), '--cursor', data.nextCursor].join(' ')]),
    ].join('\n'));
  });

task.command('add <title...>').description('Add a task').option('--parent <tsk_>')
  .option('--project <KEY|prj_>').option('--status <sts_>').option('--section <sec_>').option('--priority <1-4>')
  .option('--due <YYYY-MM-DD>').option('--label <lbl_>', 'attach a label', (value: string, previous: string[]) => [...previous, value], [])
  .option('--external <source:id>', 'external reference', (value: string, previous: string[]) => [...previous, value], [])
  .action(async (titleWords: string[], options: unknown) => {
    const ctx = cliCtx();
    const raw = parseArgs(z.object({ parent: z.string().optional(), project: z.string().optional(), status: z.string().optional(), section: z.string().optional(), priority: z.coerce.number().optional(), due: z.string().optional(), label: z.array(z.string()), external: z.array(z.string().regex(/^[^:]+:.+$/)) }).strict(), options, ctx.json);
    if (!raw) return;
    const project = await resolveTaskProject(ctx.api, raw.project);
    if (!project.ok) { emit(project, ctx.json, () => ''); return; }
    const input = parseArgs(taskCreateInputSchema, { title: titleWords.join(' '), parentId: raw.parent, projectId: project.value, statusId: raw.status, sectionId: raw.section,
      priority: raw.priority, due: raw.due ? { kind: 'date', date: raw.due } : undefined, labelIds: raw.label,
      externalRefs: raw.external.map((ref) => ({ source: ref.slice(0, ref.indexOf(':')), id: ref.slice(ref.indexOf(':') + 1) })),
    }, ctx.json);
    if (input) emit(await ctx.api.addTask(input), ctx.json, (data) => `added: ${data.task.ref} ${data.task.title} (${data.task.id})`);
  });

for (const verb of ['update', 'move'] as const) {
  task.command(verb + ' <idOrRef>')
    .option('--title <title>').option('--description <markdown>').option('--project <KEY|prj_>').option('--status <sts_>').option('--section <sec_|null>').option('--parent <tsk_|null>')
    .option('--priority <1-4>').option('--due <date|json|null>').option('--deadline <date|json|null>').option('--start <date|json|null>')
    .option('--duration-minutes <n|null>').option('--estimate <n|null>').option('--blocked <true|false>').option('--blocked-reason <text|null>').option('--assignee <act_|null>')
    .option('--dry-run').option('--external-refs <json>').option('--before <tsk_>').option('--after <tsk_>').option('--if-match <etag>').option('--cascade <complete|cancel>')
    .option('--label <lbl_>', 'replace labels', (value: string, previous: string[] = []) => [...previous, value])
    .option('--label-add <lbl_>', 'add label', (value: string, previous: string[] = []) => [...previous, value])
    .option('--label-remove <lbl_>', 'remove label', (value: string, previous: string[] = []) => [...previous, value])
    .action(async (id: string, options: unknown) => {
      const ctx = cliCtx(); const raw = z.record(z.string(), z.unknown()).parse(options);
      const project = await resolveTaskProject(ctx.api, z.string().optional().parse(raw['project']));
      if (!project.ok) { emit(project, ctx.json, () => ''); return; }
      try {
        const input = taskCliUpdate(raw, project.value);
        const ifMatch = ifMatchSchema.optional().parse(raw['ifMatch']);
        emit(await ctx.api.updateTask(id, input, ifMatch, undefined, raw['dryRun'] === true), ctx.json, (data) => 'dryRun' in data ? JSON.stringify(data) : 'updated: ' + data.task.ref);
      } catch (error) { emit(err(validation(error instanceof Error ? error.message : 'Invalid task options')), ctx.json, () => ''); }
    });
}
for (const [verb, method] of [['complete', 'completeTask'], ['cancel', 'cancelTask'], ['reopen', 'reopenTask']] as const) {
  task.command(verb + ' <idOrRef>').option('--dry-run').option('--status <sts_>').option('--cascade <complete|cancel>').option('--if-match <etag>')
    .action(async (id: string, options: unknown) => {
      const ctx = cliCtx(); const raw = z.record(z.string(), z.unknown()).parse(options);
      const input = parseArgs(taskIntentInputSchema, { statusId: raw['status'], cascade: raw['cascade'] }, ctx.json);
      if (!input) return;
      const condition = ifMatchSchema.optional().safeParse(raw['ifMatch']);
      if (!condition.success) { emit(err(validation('Invalid If-Match validator')), ctx.json, () => ''); return; }
      if (input) emit(await ctx.api[method](id, input, condition.data, undefined, raw['dryRun'] === true), ctx.json, (data) => 'dryRun' in data ? JSON.stringify(data) : verb + ': ' + data.task.ref);
    });
}

for (const [verb, method] of [['delete', 'deleteTask'], ['restore', 'restoreTask']] as const) {
  task.command(verb + ' <idOrRef>').option('--dry-run').option('--if-match <etag>')
    .action(async (id: string, options: unknown) => {
      const ctx = cliCtx(); const raw = z.record(z.string(), z.unknown()).parse(options);
      const condition = ifMatchSchema.optional().safeParse(raw['ifMatch']);
      if (!condition.success) { emit(err(validation('Invalid If-Match validator')), ctx.json, () => ''); return; }
      emit(await ctx.api[method](id, condition.data, raw['dryRun'] === true), ctx.json, (data) => 'dryRun' in data ? JSON.stringify(data) : `${verb}d: ${data.task.ref} (${data.task.id})`);
    });
}
task.command('bulk').description('Apply up to 50 task operations from a JSON file').requiredOption('--file <path>', 'JSON array of ops, or {mode, ops}')
  .option('--partial', 'apply the valid operations and report the rest (overrides the file mode)', false).option('--dry-run')
  .action(async (options: { file: string; partial: boolean; dryRun?: boolean }) => {
    const ctx = cliCtx();
    let document: unknown;
    try { document = JSON.parse(readFileSync(options.file, 'utf8')); } catch (error) {
      emit(err(validation('Cannot read the bulk file: ' + (error instanceof Error ? error.message : String(error)))), ctx.json, () => '');
      return;
    }
    const envelope = Array.isArray(document) ? { ops: document } : z.object({ mode: z.unknown(), ops: z.unknown() }).partial().loose().safeParse(document).data;
    const input = parseArgs(taskBulkEnvelopeSchema, { mode: options.partial ? 'partial' : envelope?.mode ?? 'atomic', ops: envelope?.ops }, ctx.json);
    if (!input) return;
    emit(await ctx.api.bulkTasks(input, options.dryRun === true), ctx.json, (data) => 'dryRun' in data ? JSON.stringify(data)
      : data.results.map((result) => result.ok ? `ok ${result.clientItemId}: ${result.op} ${result.task.ref}` : `failed ${result.clientItemId}: ${result.op} ${result.problem.code} ${result.problem.detail}`).join('\n'));
  });

task.command('show <idOrRef>').action(async (id: string) => {
  const ctx = cliCtx();
  const result = await ctx.api.getTask(id);
  if (!result.ok) { emit(result, ctx.json, () => ''); return; }
  emit(result, ctx.json, (value) => [value.task.ref + ' ' + value.task.title, value.task.description, 'labels: ' + value.labels.map((l) => l.name).join(', '), 'due: ' + JSON.stringify(value.task.due)].join('\n'));
});

const label = program.command('label').description('Workspace labels');
label.command('list').action(async () => {
  const ctx = cliCtx();
  emit(await collectPages((cursor) => ctx.api.listLabels(cursor ? { cursor } : {})), ctx.json, (data) => data.items.map((l) => l.id + ' ' + l.name).join('\n'));
});
label.command('add <name>').option('--color <token>').option('--dry-run').action(async (name: string, options: unknown) => {
  const ctx = cliCtx(); const raw = z.record(z.string(), z.unknown()).parse(options);
  const { dryRun, ...fields } = raw;
  const input = parseArgs(newLabelSchema, { ...fields, name }, ctx.json);
  if (input) emit(await ctx.api.addLabel(input, dryRun === true), ctx.json, (data) => JSON.stringify(data));
});
label.command('rename <id> <name>').option('--dry-run').action(async (id: string, name: string, options: unknown) => {
  const ctx = cliCtx(); const raw = z.record(z.string(), z.unknown()).parse(options);
  const input = parseArgs(labelUpdateSchema, { name }, ctx.json);
  if (input) emit(await ctx.api.updateLabel(id, input, raw['dryRun'] === true), ctx.json, (data) => JSON.stringify(data));
});
label.command('restore <id>').option('--dry-run').action(async (id: string, options: unknown) => {
  const ctx = cliCtx(); const raw = z.record(z.string(), z.unknown()).parse(options);
  emit(await ctx.api.restoreLabel(id, raw['dryRun'] === true), ctx.json, (data) => JSON.stringify(data));
});
label.command('delete <id>').option('--dry-run').action(async (id: string, options: unknown) => {
  const ctx = cliCtx(); const raw = z.record(z.string(), z.unknown()).parse(options);
  emit(await ctx.api.deleteLabel(id, raw['dryRun'] === true), ctx.json, (data) => JSON.stringify(data));
});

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
      emit(err(validation(`--board must be personal or team, got "${options.board}"`)), ctx.json, () => '');
      return;
    }
    emit(await ctx.api.listCards(board), ctx.json, (data) =>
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
      emit(err(validation(`--board must be personal or team, got "${options.board}"`)), ctx.json, () => '');
      return;
    }
    const input = parseArgs(
      cardCreateInputSchema,
      { title: titleWords.join(' '), board, column: options.column },
      ctx.json,
    );
    if (input === undefined) return;
    emit(
      await ctx.api.addCard(input),
      ctx.json,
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
      emit(err(validation(`--board must be personal or team, got "${options.board}"`)), ctx.json, () => '');
      return;
    }
    const toIndex = options.index === undefined ? Number.MAX_SAFE_INTEGER : Number(options.index);
    const input = parseArgs(
      cardMoveInputSchema,
      { cardId: id, board, toColumn: options.to, toIndex },
      ctx.json,
    );
    if (input === undefined) return;
    emit(
      await ctx.api.moveCard(input),
      ctx.json,
      (data) => `moved: ${data.card.title} -> [${data.card.column}#${data.card.position}] (${data.card.id.slice(0, 8)})`,
    );
  });

const member = program
  .command('member')
  .description('End customers (members) in the active tenant — staff only (owner/admin)');

member.command('list').description('List members').action(async () => {
  const ctx = cliCtx();
  emit(await ctx.api.listMembers(), ctx.json, (data) =>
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
      ctx.json,
    );
    if (input === undefined) return;
    emit(await ctx.api.ensureMember(input), ctx.json, (data) =>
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
        ctx.json,
      );
      if (input === undefined) return;
      emit(await ctx.api.updateMember(input), ctx.json, (data) =>
        `updated: ${data.member.email} (${data.member.id.slice(0, 8)})`,
      );
    },
  );

member
  .command('remove <id>')
  .description('Remove a member and their tenant-scoped data (the global account is untouched)')
  .action(async (id: string) => {
    const ctx = cliCtx();
    const input = parseArgs(memberRemoveInputSchema, { id }, ctx.json);
    if (input === undefined) return;
    emit(await ctx.api.removeMember(input), ctx.json, (data) =>
      `removed: ${data.memberId} (members deleted: ${data.deleted.members})`,
    );
  });

member
  .command('export <id>')
  .description('Export one member as a JSON dump (GDPR access/portability)')
  .action(async (id: string) => {
    const ctx = cliCtx();
    const input = parseArgs(memberRemoveInputSchema, { id }, ctx.json);
    if (input === undefined) return;
    emit(await ctx.api.exportMember(input.id), ctx.json, (data) =>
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
  emit(await ctx.api.listStaff(), ctx.json, (data) =>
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
    const input = parseArgs(staffGrantInputSchema, { email }, ctx.json);
    if (input === undefined) return;
    emit(await ctx.api.grantStaff(input), ctx.json, (data) =>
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
      ctx.json,
    );
    if (input === undefined) return;
    emit(await ctx.api.revokeStaff(input), ctx.json, (data) =>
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
  emit(await ctx.api.listDomains(), ctx.json, (data) => {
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
    const input = parseArgs(domainAddInputSchema, { domain: domainArg }, ctx.json);
    if (input === undefined) return;
    emit(await ctx.api.addDomain(input), ctx.json, (data) => {
      const summary = `attached: ${data.domain.domain} (${data.domain.verified ? 'verified' : 'pending'})`;
      return `${summary}${requiredDnsRecordsBlock(data.requiredDnsRecords ?? [])}`;
    });
  });

domain
  .command('check <domain>')
  .description('Re-verify a domain against the DNS target (owner-only)')
  .action(async (domainArg: string) => {
    const ctx = cliCtx();
    const input = parseArgs(domainAddInputSchema, { domain: domainArg }, ctx.json);
    if (input === undefined) return;
    emit(await ctx.api.checkDomain(input), ctx.json, (data) => {
      const summary = `${data.domain.domain}: ${data.domain.verified ? 'verified' : 'pending'} — ${data.check.detail}`;
      return `${summary}${requiredDnsRecordsBlock(data.requiredDnsRecords ?? [])}`;
    });
  });

domain
  .command('remove <domain>')
  .description('Detach a custom domain (owner-only)')
  .action(async (domainArg: string) => {
    const ctx = cliCtx();
    const input = parseArgs(domainAddInputSchema, { domain: domainArg }, ctx.json);
    if (input === undefined) return;
    emit(await ctx.api.removeDomain(input), ctx.json, (data) =>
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
    const slug = parseArgs(canonicalSlugSchema, tenantArg, ctx.json);
    if (slug === undefined) return;
    // Two-step, exercising the content-version flow: discover the current
    // version, then fetch the long-cached profile keyed on it.
    const discovery = await ctx.publicApi.publicTenantDiscovery(slug);
    if (!discovery.ok) {
      emit(discovery, ctx.json, () => '');
      return;
    }
    emit(
      await ctx.publicApi.publicTenantProfile(slug, discovery.value.contentVersion),
      ctx.json,
      (profile) => `${profile.slug}\t${profile.displayName}\t(v${profile.contentVersion})`,
    );
  });

const wantsJson = process.argv.includes('--json');
try {
  await program.parseAsync(process.argv);
} catch (error) {
  if (error instanceof CliBail) {
    // cliCtx already emitted the validation envelope and set the exit code.
  } else if (error instanceof CommanderError) {
    // Commander parse failure surfaced via exitOverride. exitCode 0 = help/version
    // whose text is already on stdout; anything else is a real parse failure that
    // must become one validation envelope with the taxonomy exit code.
    if (error.exitCode !== 0) {
      emit(err(validation(error.message.replace(/^error:\s*/i, ''))), wantsJson, () => '');
    }
  } else if (error instanceof Error && error.message.startsWith('taskoid:')) {
    emit(err(internal(error.message)), wantsJson, () => '');
  } else {
    throw error;
  }
}
