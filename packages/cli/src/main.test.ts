import { taskCreateInputSchema } from '@taskoid/contract';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { toProblem } from '@taskoid/contract';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from 'vitest';
import { z } from 'zod';

import type * as ClientModule from '@taskoid/client';
import type { ApiClientOptions } from '@taskoid/client';
import { appError, encodePublicId, err, formatApiToken, ok, planTodoistImport, todoistSnapshotSchema, type AppError, type Result } from '@taskoid/domain';

import pkg from '../package.json' with { type: 'json' };

import type * as ConfigModule from './config.js';
import { tryWithFileLockSync } from './local-mutex.js';
import type * as OAuthCredentialsModule from './oauth-credentials.js';
import type * as TodoistReceiptsModule from './todoist-import-receipts.js';
import type {
  CliConfig,
  CliProfile,
  ResolveCliConfigInput,
  ResolvedCliConfig,
} from './config.js';

type Async<T> = () => Promise<Result<T, AppError>>;
type AsyncIn<I, T> = (input: I) => Promise<Result<T, AppError>>;

type Health = { status: 'ok'; database: string; version: string };
type Me = { email: string; tenant: { name: string; slug: string; staffRole: string | null } | null };
type Membership = { tenant: { slug: string; name: string }; staffRole: string };
type TenantList = { tenants: Membership[] };
type TenantCreate = { tenant: { name: string; slug: string } };
type TodoList = { todos: { id: string; title: string }[] };
type TaskPage = { items: { id: string; title: string }[]; nextCursor: string | null };
type TodoCreate = { todo: { id: string; title: string } };
type CardItem = { id: string; title: string; column: string; position: number };
type CardList = { cards: CardItem[] };
type CardWrite = { card: CardItem };
type Session = { token: string | null };
type PublicDiscovery = { slug: string; contentVersion: string };
type PublicProfile = { slug: string; displayName: string; contentVersion: string };
type RequiredDnsRecord = {
  type: string;
  name: string;
  value: string;
  purpose: 'ownership-verification' | 'pointing';
};
type TenantDomain = {
  id: string;
  tenantId: string;
  domain: string;
  kind: 'custom';
  verified: boolean;
};
type DomainAdd = { domain: TenantDomain; requiredDnsRecords?: RequiredDnsRecord[] };
type DomainCheck = {
  domain: TenantDomain;
  check: { resolved: boolean; detail: string };
  requiredDnsRecords?: RequiredDnsRecord[];
};

type Workspace = { id: string; name: string; locale: string };
interface FakeApi {
  listWorkLogs: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  getWorkLog: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  upsertWorkLog: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  updateWorkLog: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  linkWorkLogTask: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  addWorkLogEvent: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  routeWorkLog: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  linkWorkLogThread: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  listT3HostMappings: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  mapT3Host: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  unmapT3Host: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  listEpics: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  overview: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  agentFeed: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  portfolio: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  getEpic: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  createEpic: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  commitEpicBatch: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  updateEpic: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  deleteEpic: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  startEpic: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  completeEpic: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  cancelEpic: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  reopenEpic: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  restoreEpic: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  updateTask: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  completeTask: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  cancelTask: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  reopenTask: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  getTask: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  listTaskRelations: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  deleteTaskRelation: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  listLabels: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  getLabel: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  addLabel: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  updateLabel: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  deleteLabel: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  bulkTasks: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  revertAudit: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  projects: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  projectGet: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  projectCreate: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  projectUpdate: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  projectDelete: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  projectArchive: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  projectUnarchive: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  statuses: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  statusGet: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  statusCreate: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  statusUpdate: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  statusDelete: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  sections: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  sectionGet: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  sectionCreate: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  sectionUpdate: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  sectionDelete: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  sectionArchive: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  currentMe: Mock<Async<{ email: string; workspace: Workspace }>>;
  workspace: Mock<Async<Workspace>>;
  updateWorkspace: Mock<AsyncIn<{ locale?: string; weekStart?: number; timezone?: string; name?: string }, Workspace | { dryRun: true }>>;
  health: Mock<Async<Health>>;
  healthLive: Mock<Async<{ status: 'ok'; version: string }>>;
  healthReady: Mock<Async<Health>>;
  me: Mock<Async<Me>>;
  listTenants: Mock<Async<TenantList>>;
  createTenant: Mock<AsyncIn<{ slug: string; name: string }, TenantCreate>>;
  listAudit: Mock<AsyncIn<{ cursor?: string; limit?: number }, { items: { seq: string; action: string; entityId: string }[]; nextCursor: string | null }>>;
  listTasks: Mock<AsyncIn<{ cursor?: string; limit?: number }, TaskPage>>;
  createTask: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  quickAddTask: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  removeMember: Mock<(...args: unknown[]) => Promise<Result<unknown, AppError>>>;
  listTodos: Mock<Async<TodoList>>;
  addTodo: Mock<AsyncIn<{ title: string }, TodoCreate>>;
  listCards: Mock<Async<CardList>>;
  addCard: Mock<AsyncIn<{ title: string; board: string; column: string }, CardWrite>>;
  moveCard: Mock<AsyncIn<{ cardId: string; board: string; toColumn: string; toIndex: number }, CardWrite>>;
  addDomain: Mock<AsyncIn<{ domain: string }, DomainAdd>>;
  checkDomain: Mock<AsyncIn<{ domain: string }, DomainCheck>>;
  publicTenantDiscovery: Mock<AsyncIn<string, PublicDiscovery>>;
  publicTenantProfile: Mock<(slug: string, version: string) => Promise<Result<PublicProfile, AppError>>>;
}

interface FakeAuth {
  signUp: Mock<AsyncIn<{ name: string; email: string; password: string }, Session>>;
  signIn: Mock<AsyncIn<{ email: string; password: string }, Session>>;
  signOut: Mock<Async<void>>;
  changePassword: Mock<AsyncIn<{
    currentPassword: string;
    newPassword: string;
    revokeOtherSessions: boolean;
  }, void>>;
}

interface Hoisted {
  config: CliConfig;
  loadError: Error | null;
  repoDetected: boolean;
  saved: CliConfig[];
  apiOptions: ApiClientOptions | null;
  clientOptions: ApiClientOptions[];
  importReceipts: ReturnType<typeof TodoistReceiptsModule.fileTodoistImportReceipts> | null;
  authBaseUrl: string | null;
  onToken: ((token: string) => void) | null;
  lockFile: (() => string) | null;
  lockTimeoutMs: number | undefined;
  api: FakeApi;
  auth: FakeAuth;
}

const h = vi.hoisted(
  (): Hoisted => ({
    config: {
      version: 2,
      currentOrigin: 'http://localhost:46317',
      profiles: {
        'http://localhost:46317': { token: null, tenant: null },
      },
    },
    loadError: null,
    repoDetected: false,
    saved: [],
    apiOptions: null,
    clientOptions: [],
    importReceipts: null,
    authBaseUrl: null,
    onToken: null,
    lockFile: null,
    lockTimeoutMs: undefined,
    api: {
      listWorkLogs: vi.fn(), getWorkLog: vi.fn(), upsertWorkLog: vi.fn(), updateWorkLog: vi.fn(), linkWorkLogTask: vi.fn(), addWorkLogEvent: vi.fn(), routeWorkLog: vi.fn(),
      linkWorkLogThread: vi.fn(), listT3HostMappings: vi.fn(), mapT3Host: vi.fn(), unmapT3Host: vi.fn(),
      overview: vi.fn(), agentFeed: vi.fn(), portfolio: vi.fn(),
      listEpics: vi.fn(), getEpic: vi.fn(), createEpic: vi.fn(), commitEpicBatch: vi.fn(), updateEpic: vi.fn(), deleteEpic: vi.fn(),
      startEpic: vi.fn(), completeEpic: vi.fn(), cancelEpic: vi.fn(), reopenEpic: vi.fn(), restoreEpic: vi.fn(),
      updateTask: vi.fn(),
      completeTask: vi.fn(),
      cancelTask: vi.fn(),
      reopenTask: vi.fn(),
      getTask: vi.fn(),
      listTaskRelations: vi.fn(),
      deleteTaskRelation: vi.fn(),
      listLabels: vi.fn(),
      getLabel: vi.fn(),
      addLabel: vi.fn(),
      updateLabel: vi.fn(),
      deleteLabel: vi.fn(),
      bulkTasks: vi.fn(),
      revertAudit: vi.fn(),
      projects: vi.fn(),
      projectGet: vi.fn(),
      projectCreate: vi.fn(),
      projectUpdate: vi.fn(),
      projectDelete: vi.fn(),
      projectArchive: vi.fn(),
      projectUnarchive: vi.fn(),
      statuses: vi.fn(),
      statusGet: vi.fn(),
      statusCreate: vi.fn(),
      statusUpdate: vi.fn(),
      statusDelete: vi.fn(),
      sections: vi.fn(),
      sectionGet: vi.fn(),
      sectionCreate: vi.fn(),
      sectionUpdate: vi.fn(),
      sectionDelete: vi.fn(),
      sectionArchive: vi.fn(),
      currentMe: vi.fn(), workspace: vi.fn(), updateWorkspace: vi.fn(),
      health: vi.fn<Async<Health>>(),
      healthLive: vi.fn<Async<{ status: 'ok'; version: string }>>(),
      healthReady: vi.fn<Async<Health>>(),
      me: vi.fn<Async<Me>>(),
      listTenants: vi.fn<Async<TenantList>>(),
      createTenant: vi.fn<AsyncIn<{ slug: string; name: string }, TenantCreate>>(),
      listAudit: vi.fn<AsyncIn<{ cursor?: string; limit?: number }, { items: { seq: string; action: string; entityId: string }[]; nextCursor: string | null }>>(),
      listTasks: vi.fn<AsyncIn<{ cursor?: string; limit?: number }, TaskPage>>(),
      createTask: vi.fn(),
      quickAddTask: vi.fn(),
      removeMember: vi.fn(),
      listTodos: vi.fn<Async<TodoList>>(),
      addTodo: vi.fn<AsyncIn<{ title: string }, TodoCreate>>(),
      listCards: vi.fn<Async<CardList>>(),
      addCard: vi.fn<AsyncIn<{ title: string; board: string; column: string }, CardWrite>>(),
      moveCard: vi.fn<AsyncIn<{ cardId: string; board: string; toColumn: string; toIndex: number }, CardWrite>>(),
      addDomain: vi.fn<AsyncIn<{ domain: string }, DomainAdd>>(),
      checkDomain: vi.fn<AsyncIn<{ domain: string }, DomainCheck>>(),
      publicTenantDiscovery: vi.fn<AsyncIn<string, PublicDiscovery>>(),
      publicTenantProfile: vi.fn<(slug: string, version: string) => Promise<Result<PublicProfile, AppError>>>(),
    },
    auth: {
      signUp: vi.fn<AsyncIn<{ name: string; email: string; password: string }, Session>>(),
      signIn: vi.fn<AsyncIn<{ email: string; password: string }, Session>>(),
      signOut: vi.fn<Async<void>>(),
      changePassword: vi.fn<AsyncIn<{
        currentPassword: string;
        newPassword: string;
        revokeOtherSessions: boolean;
      }, void>>(),
    },
  }),
);

vi.mock('./oauth-credentials.js', async (importOriginal) => {
  const actual = await importOriginal<typeof OAuthCredentialsModule>();
  const withFileLock: typeof actual.withFileLock = (path, work, options) =>
    actual.withFileLock(path, work, { ...options, ...(h.lockTimeoutMs === undefined ? {} : { timeoutMs: h.lockTimeoutMs, pollMs: 5 }) });
  return { ...actual, withFileLock };
});

vi.mock('./config.js', async (importOriginal) => ({
  cliAuthModeSchema: (await importOriginal<typeof ConfigModule>()).cliAuthModeSchema,
  configLockFile: (h.lockFile = (await importOriginal<typeof ConfigModule>()).configLockFile),
  apiOrigin: (apiUrl: string): string => new URL(apiUrl).origin,
  loadConfig: (): CliConfig => {
    if (h.loadError) throw h.loadError;
    return h.config;
  },
  resolveCliConfig: (input: ResolveCliConfigInput): ResolvedCliConfig => {
    const selection =
      input.apiUrl !== undefined
        ? { apiUrl: input.apiUrl, originSource: 'flag' as const }
        : input.env.TASKOID_API_URL !== undefined
          ? { apiUrl: input.env.TASKOID_API_URL, originSource: 'env' as const }
          : h.repoDetected
            ? { apiUrl: 'http://localhost:46317', originSource: 'repo' as const }
            : { apiUrl: input.config.currentOrigin, originSource: 'stored' as const };
    const origin = new URL(selection.apiUrl).origin;
    const profile = input.config.profiles[origin] ?? { token: null, tenant: null };
    return {
      ...selection,
      origin,
      profile,
      tenant: input.tenant ?? input.env.TASKOID_TENANT ?? profile.tenant,
    };
  },
  saveConfig: (config: CliConfig): void => {
    if (tryWithFileLockSync(lockFile(), () => undefined)) throw new Error('the config was saved without the config lock');
    h.saved.push(config);
  },
  updateOriginProfile: (
    config: CliConfig,
    origin: string,
    patch: Partial<CliProfile>,
    setCurrent: boolean,
  ): CliConfig => ({
    ...config,
    currentOrigin: setCurrent ? origin : config.currentOrigin,
    profiles: {
      ...config.profiles,
      [origin]: {
        ...(config.profiles[origin] ?? { token: null, tenant: null }),
        ...patch,
      },
    },
  }),
}));

vi.mock('@taskoid/client', async (importOriginal) => ({
  collectPages: (await importOriginal<typeof ClientModule>()).collectPages,
  // Capture the FIRST client built (the primary authed one); cliCtx also builds a
  // second, header-less client for the public surface.
  createApiClient: (options: ApiClientOptions): FakeApi => {
    h.apiOptions ??= options;
    h.clientOptions.push(options);
    return h.api;
  },
}));

// run() resets the module registry to rebuild the commander singleton; pinning these
// stateless packages as mocks keeps them out of that reset, so they load once per file.
vi.mock('@taskoid/mcp', (importOriginal) => importOriginal());
vi.mock('@taskoid/contract', (importOriginal) => importOriginal());
vi.mock('@taskoid/domain', (importOriginal) => importOriginal());

vi.mock('@taskoid/auth-client', () => ({
  createCliAuthAdapter: (baseUrl: string, onToken: (token: string) => void): FakeAuth => {
    h.authBaseUrl = baseUrl;
    h.onToken = onToken;
    return h.auth;
  },
}));

vi.mock('./todoist-import-receipts.js', async (importOriginal) => ({
  ...await importOriginal<typeof TodoistReceiptsModule>(),
  fileTodoistImportReceipts: () => h.importReceipts ?? ({
    read: () => ({ workspaceId: null, markers: {}, pending: {}, pendingBatches: {}, fields: {}, updates: {}, completed: {}, commentTasks: {} }),
    save: () => { throw new Error('Unexpected import receipt write'); },
    exclusive: () => { throw new Error('Unexpected import commit'); },
  }),
}));

const lockFile = (): string => {
  if (h.lockFile === null) throw new Error('the config module is not loaded yet');
  return h.lockFile();
};

const originalArgv = process.argv;
const originalHome = process.env['HOME'];
const testHome = mkdtempSync(join(tmpdir(), 'taskoid-main-home-'));
beforeAll(() => {
  process.env['HOME'] = testHome;
});
afterAll(() => {
  if (originalHome === undefined) delete process.env['HOME'];
  else process.env['HOME'] = originalHome;
  rmSync(testHome, { recursive: true, force: true });
});
const originalApiUrlEnv = process.env['TASKOID_API_URL'];
const originalTenantEnv = process.env['TASKOID_TENANT'];

const catalogItem = { id: 'catalog-item', key: 'ONE', name: 'One', category: 'started', archivedAt: null };

const singleProfile = (
  origin: string,
  token: string | null,
  tenant: string | null,
): CliConfig => ({
  version: 2,
  currentOrigin: origin,
  profiles: {
    [origin]: { token, tenant },
  },
});

let logSpy: MockInstance<typeof console.log>;
let errorSpy: MockInstance<typeof console.error>;

const run = async (...args: string[]): Promise<void> => {
  process.argv = ['node', 'taskoid', ...args];
  vi.resetModules();
  await (await import('./main.js')).done;
};

const soleJson = (): unknown => {
  expect(logSpy).toHaveBeenCalledTimes(1);
  const [line] = logSpy.mock.calls[0] ?? [];
  return JSON.parse(String(line));
};

beforeEach(() => {
  h.config = singleProfile('http://localhost:46317', null, null);
  h.loadError = null;
  h.repoDetected = false;
  delete process.env['TASKOID_API_URL'];
  delete process.env['TASKOID_TENANT'];
  h.saved = [];
  h.apiOptions = null;
  h.clientOptions = [];
  h.importReceipts = null;
  h.authBaseUrl = null;
  h.onToken = null;
  h.lockTimeoutMs = undefined;
  rmSync(join(testHome, '.config'), { recursive: true, force: true });

  for (const fn of [
    h.api.currentMe, h.api.workspace, h.api.updateWorkspace, h.api.commitEpicBatch,
    h.api.overview, h.api.agentFeed, h.api.portfolio,
    h.api.health,
    h.api.healthLive,
    h.api.healthReady,
    h.api.me,
    h.api.listTenants,
    h.api.createTenant,
    h.api.listAudit,
    h.api.listTasks,
    h.api.listTaskRelations,
    h.api.deleteTaskRelation,
    h.api.createTask,
    h.api.listTodos,
    h.api.addTodo,
    h.api.listCards,
    h.api.addCard,
    h.api.moveCard,
    h.api.addDomain,
    h.api.checkDomain,
    h.api.publicTenantDiscovery,
    h.api.publicTenantProfile,
  ]) {
    fn.mockReset();
  }
  h.api.getTask.mockReset().mockResolvedValue(ok({ id: 'label-item' }));
  h.api.listLabels.mockReset().mockResolvedValue(ok({ id: 'label-item' }));
  h.api.getLabel.mockReset().mockResolvedValue(ok({ id: 'label-item' }));
  h.api.addLabel.mockReset().mockResolvedValue(ok({ id: 'label-item' }));
  h.api.updateLabel.mockReset().mockResolvedValue(ok({ id: 'label-item' }));
  h.api.deleteLabel.mockReset().mockResolvedValue(ok({ id: 'label-item' }));
  h.api.bulkTasks.mockReset().mockResolvedValue(ok({ mode: 'atomic', results: [] }));
  h.api.revertAudit.mockReset().mockResolvedValue(ok({ dryRun: true, result: {}, changes: [], warnings: [] }));
  h.api.projects.mockReset().mockResolvedValue(ok({ items: [catalogItem], nextCursor: null }));
  h.api.projectGet.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.projectCreate.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.projectUpdate.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.projectDelete.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.projectArchive.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.projectUnarchive.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.statuses.mockReset().mockResolvedValue(ok({ items: [catalogItem], nextCursor: null }));
  h.api.statusGet.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.statusCreate.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.statusUpdate.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.statusDelete.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.sections.mockReset().mockResolvedValue(ok({ items: [catalogItem], nextCursor: null }));
  h.api.sectionGet.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.sectionCreate.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.sectionUpdate.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.sectionDelete.mockReset().mockResolvedValue(ok(catalogItem));
  h.api.sectionArchive.mockReset().mockResolvedValue(ok(catalogItem));
  h.auth.signUp.mockReset();
  h.auth.signIn.mockReset();
  h.auth.signOut.mockReset();
  h.auth.changePassword.mockReset();

  h.api.health.mockResolvedValue(ok({ status: 'ok', database: 'up', version: '1.2.3', sha: 'cafe1234' }));
  h.api.me.mockResolvedValue(ok({ email: 'demo@x', tenant: null }));
  h.api.listTenants.mockResolvedValue(ok({ tenants: [], canCreateTenant: true }));
  h.api.createTenant.mockResolvedValue(ok({ tenant: { name: 'Acme Corp', slug: 'acme-corp' } }));
  h.api.listAudit.mockResolvedValue(ok({ items: [], nextCursor: null }));
  h.api.listTasks.mockResolvedValue(ok({ items: [], nextCursor: null }));
  h.api.createTask.mockResolvedValue(ok({ task: { id: 'task-1234abcd', title: 'Pierwsze zadanie' } }));
  h.api.listTodos.mockResolvedValue(ok({ todos: [] }));
  h.api.addTodo.mockResolvedValue(ok({ todo: { id: 'todo-1234abcd', title: 'buy milk' } }));
  h.api.listCards.mockResolvedValue(ok({ cards: [] }));
  h.api.addCard.mockResolvedValue(
    ok({ card: { id: 'card-1234abcd', title: 'ship it', column: 'todo', position: 0 } }),
  );
  h.api.moveCard.mockResolvedValue(
    ok({ card: { id: 'card-1234abcd', title: 'ship it', column: 'doing', position: 1 } }),
  );
  h.api.addDomain.mockResolvedValue(
    ok({
      domain: {
        id: 'domain-1',
        tenantId: 'tenant-1',
        domain: 'shop.example.com',
        kind: 'custom',
        verified: false,
      },
      requiredDnsRecords: [],
    }),
  );
  h.api.checkDomain.mockResolvedValue(
    ok({
      domain: {
        id: 'domain-1',
        tenantId: 'tenant-1',
        domain: 'shop.example.com',
        kind: 'custom',
        verified: false,
      },
      check: { resolved: false, detail: 'DNS is pending' },
      requiredDnsRecords: [],
    }),
  );
  h.api.publicTenantDiscovery.mockResolvedValue(ok({ slug: 'acme', contentVersion: 'v1abc' }));
  h.api.publicTenantProfile.mockResolvedValue(
    ok({ slug: 'acme', displayName: 'Acme Corp', contentVersion: 'v1abc' }),
  );
  h.auth.signIn.mockResolvedValue(ok({ token: 'sess-tok', twoFactorRedirect: false }));
  h.auth.signUp.mockResolvedValue(ok({ token: 'reg-tok', twoFactorRedirect: false }));
  h.auth.signOut.mockResolvedValue(ok(undefined));
  h.auth.changePassword.mockResolvedValue(ok(undefined));

  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  process.exitCode = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

afterAll(() => {
  process.argv = originalArgv;
  if (originalApiUrlEnv === undefined) delete process.env['TASKOID_API_URL'];
  else process.env['TASKOID_API_URL'] = originalApiUrlEnv;
  if (originalTenantEnv === undefined) delete process.env['TASKOID_TENANT'];
  else process.env['TASKOID_TENANT'] = originalTenantEnv;
});

describe('command wiring', () => {
  it('emits the manifest version as one JSON envelope', async () => {
    await run('--json', 'version');

    expect(soleJson()).toEqual({
      ok: true,
      data: { name: 'taskoid', version: pkg.version },
    });
  });

  it('prints the manifest version for --version without a JSON envelope or failure exit', async () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await run('--version');

    expect(stdoutSpy).toHaveBeenCalledWith(`${pkg.version}\n`);
    expect(logSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it('routes `health` to api.health and prints the human summary', async () => {
    await run('health');

    expect(h.api.health).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('status=ok db=up v1.2.3 sha=cafe1234');
    expect(process.exitCode).toBe(0);
  });

  it('routes `whoami` to api.me and prints the tenant-less summary', async () => {
    await run('whoami');

    expect(h.api.me).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('demo@x (no tenant selected)');
  });

  it('formats `whoami` with the active tenant and staff role', async () => {
    h.api.me.mockResolvedValue(
      ok({ email: 'demo@x', tenant: { name: 'Acme', slug: 'acme', staffRole: 'owner' } }),
    );

    await run('whoami');

    expect(logSpy).toHaveBeenCalledExactlyOnceWith('demo@x @ Acme (acme, staff: owner)');
  });

  it('falls back to "none" when the active tenant has no staff role', async () => {
    h.api.me.mockResolvedValue(
      ok({ email: 'demo@x', tenant: { name: 'Acme', slug: 'acme', staffRole: null } }),
    );

    await run('whoami');

    expect(logSpy).toHaveBeenCalledExactlyOnceWith('demo@x @ Acme (acme, staff: none)');
  });

  it('lists administered tenants for `tenant list`', async () => {
    h.api.listTenants.mockResolvedValue(
      ok({ tenants: [{ tenant: { slug: 'acme', name: 'Acme' }, staffRole: 'owner' }], canCreateTenant: true }),
    );

    await run('tenant', 'list');

    expect(h.api.listTenants).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('acme\tAcme\t(owner)');
  });

  it('reports the empty state for `tenant list`', async () => {
    await run('tenant', 'list');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('no staff tenants');
  });

  it('formats a non-empty `todo list`', async () => {
    h.api.listTodos.mockResolvedValue(
      ok({ todos: [{ id: 'abcdef1234', title: 'Ship it' }] }),
    );

    await run('todo', 'list');

    expect(logSpy).toHaveBeenCalledExactlyOnceWith('- Ship it  (abcdef12)');
  });

  it('reports the empty state for `todo list`', async () => {
    await run('todo', 'list');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('no todos');
  });

  it('joins variadic words and calls api.addTodo with the assembled title', async () => {
    await run('todo', 'add', 'buy', 'milk');

    expect(h.api.addTodo).toHaveBeenCalledExactlyOnceWith({ title: 'buy milk' });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('added: buy milk (todo-123)');
  });

  it('routes `todo list` to api.listTodos', async () => {
    await run('todo', 'list');
    expect(h.api.listTodos).toHaveBeenCalledTimes(1);
  });

  it('derives the tenant slug from the name when --slug is omitted', async () => {
    await run('tenant', 'create', 'Acme', 'Corp');
    expect(h.api.createTenant).toHaveBeenCalledExactlyOnceWith({ slug: 'acme-corp', name: 'Acme Corp' });
  });

  it('uses the explicit --slug override for `tenant create`', async () => {
    await run('tenant', 'create', '--slug', 'custom-slug', 'Acme', 'Corp');
    expect(h.api.createTenant).toHaveBeenCalledExactlyOnceWith({ slug: 'custom-slug', name: 'Acme Corp' });
  });
});

describe('task commands', () => {
  it('prints the exact task add JSON success envelope and exits zero', async () => {
    const task = {
      id: 'task-1234abcd',
      tenantId: 't-acme',
      title: 'Pierwsze zadanie',
      createdBy: 'u1',
      createdAt: '2026-07-03T00:00:00.000Z',
    };
    h.api.createTask.mockResolvedValue(ok({ task }));

    await run('task', 'add', 'Pierwsze zadanie', '--json');

    expect(h.api.createTask).toHaveBeenCalledExactlyOnceWith(taskCreateInputSchema.parse({ title: 'Pierwsze zadanie' }), false);
    expect(logSpy).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ ok: true, data: { task } }, null, 2));
    expect(soleJson()).toEqual({ ok: true, data: { task } });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it('prints the exact task error envelope and its taxonomy exit code', async () => {
    h.api.createTask.mockResolvedValue(err(appError('forbidden', 'Task access denied')));

    await run('task', 'add', 'Denied', '--json');

    expect(soleJson()).toEqual(toProblem({ code: 'forbidden', message: 'Task access denied' }, { instance: 'urn:taskoid:cli', requestId: expect.any(String) }));
    expect(process.exitCode).toBe(4);
  });

  it('rejects a blank task without calling the API', async () => {
    await run('task', 'add', '   ', '--json');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(h.api.createTask).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });

  it('emits one task page as one JSON envelope', async () => {
    const page = { items: [{ id: 'task-1', title: 'First task' }], nextCursor: 'c1' };
    h.api.listTasks.mockResolvedValue(ok(page));
    await run('task', 'list', '--json');
    expect(h.api.listTasks).toHaveBeenCalledExactlyOnceWith({});
    expect(soleJson()).toEqual({ ok: true, data: page });
    expect(process.exitCode).toBe(0);
  });

  it('passes --cursor and --limit through to the API', async () => {
    await run('task', 'list', '--cursor', 'c1', '--limit', '2', '--json');
    expect(h.api.listTasks).toHaveBeenCalledExactlyOnceWith({ cursor: 'c1', limit: 2 });
  });

  it.each(['0', '201', 'two'])('rejects --limit %s without calling the API', async (limit) => {
    await run('task', 'list', '--limit', limit, '--json');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(h.api.listTasks).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });

  it('follows every page with --all', async () => {
    h.api.listTasks
      .mockResolvedValueOnce(ok({ items: [{ id: 'task-1', title: 'One' }], nextCursor: 'c1' }))
      .mockResolvedValueOnce(ok({ items: [{ id: 'task-2', title: 'Two' }], nextCursor: 'c2' }))
      .mockResolvedValueOnce(ok({ items: [{ id: 'task-3', title: 'Three' }], nextCursor: null }));
    await run('task', 'list', '--all', '--limit', '1', '--json');
    expect(h.api.listTasks.mock.calls).toEqual([[{ limit: 1 }], [{ limit: 1, cursor: 'c1' }], [{ limit: 1, cursor: 'c2' }]]);
    expect(soleJson()).toEqual({
      ok: true,
      data: {
        items: [{ id: 'task-1', title: 'One' }, { id: 'task-2', title: 'Two' }, { id: 'task-3', title: 'Three' }],
        nextCursor: null,
      },
    });
  });

  it('prints the task empty state', async () => {
    await run('task', 'list');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('no tasks');
  });

  it('prints full public ids for tasks created in the same millisecond', async () => {
    const first = { id: 'tsk_01jgfjjz00e008000000000001', title: 'Pierwsze zadanie', ref: 'INB-1' };
    const second = { id: 'tsk_01jgfjjz00e008000000000002', title: 'Drugie zadanie', ref: 'INB-2' };
    const lines = [first, second].map((task) => `- ${task.ref} ${task.title} (${task.id})`).join('\n');
    h.api.listTasks.mockResolvedValue(ok({ items: [first, second], nextCursor: null }));
    await run('task', 'list');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith(lines);
    logSpy.mockClear();
    h.api.listTasks.mockResolvedValue(ok({ items: [first, second], nextCursor: 'c1' }));
    await run('task', 'list');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith(`${lines}\nmore: taskoid task list --cursor c1`);
    logSpy.mockClear();
    h.api.createTask.mockResolvedValue(ok({ task: first }));
    await run('task', 'add', 'Pierwsze', 'zadanie');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith(`added: ${first.ref} ${first.title} (${first.id})`);
    logSpy.mockClear();
    h.api.createTask.mockResolvedValue(ok({ task: second }));
    await run('task', 'add', 'Drugie', 'zadanie');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith(`added: ${second.ref} ${second.title} (${second.id})`);
  });
});

describe('task relation commands', () => {
  it('retries a lost unlink response by relation id without looking up the deleted edge', async () => {
    const relationId = 'rel_' + '1'.repeat(26);
    const taskId = 'tsk_' + '2'.repeat(26);
    const edge = { id: relationId, kind: 'blocks', task: { id: taskId } };
    h.api.listTaskRelations.mockResolvedValueOnce(ok({ relations: [edge] })).mockResolvedValue(ok({ relations: [] }));
    h.api.deleteTaskRelation.mockResolvedValueOnce(err(appError('internal', 'Response lost'))).mockResolvedValue(ok({ relation: edge }));
    const args = ['--idempotency-key', 'unlink-retry', 'task', 'unlink', 'INB-1'];
    const currentKey = () => h.apiOptions?.headers?.()['Idempotency-Key'];
    await run(...args, '--blocks', taskId);
    expect(process.exitCode).not.toBe(0);
    expect(currentKey()).toBe('unlink-retry');
    process.exitCode = 0;
    h.apiOptions = null;
    await run(...args, '--relation', relationId);
    expect(currentKey()).toBe('unlink-retry');
    expect(h.api.listTaskRelations).toHaveBeenCalledExactlyOnceWith('INB-1');
    expect(h.api.deleteTaskRelation.mock.calls).toEqual([['INB-1', relationId, false], ['INB-1', relationId, false]]);
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('unlinked: ' + relationId + ' blocks');
    expect(process.exitCode).toBe(0);
  });

  it('rejects combining a relation id with a kind flag', async () => {
    await run('--json', 'task', 'unlink', 'INB-1', '--relation', 'rel_' + '1'.repeat(26), '--blocks', 'INB-2');
    expect(soleJson()).toMatchObject({ code: 'validation' });
    expect(h.api.listTaskRelations).not.toHaveBeenCalled();
    expect(h.api.deleteTaskRelation).not.toHaveBeenCalled();
  });
});

describe('card commands', () => {
  it('reports the empty state for `card list`', async () => {
    await run('card', 'list');
    expect(h.api.listCards).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('no cards');
  });

  it('groups a non-empty `card list` by column then position', async () => {
    h.api.listCards.mockResolvedValue(
      ok({
        cards: [
          { id: 'ddddddddaa', title: 'Deploy', column: 'doing', position: 1 },
          { id: 'aaaaaaaabb', title: 'Design', column: 'doing', position: 0 },
          { id: 'ccccccccdd', title: 'Done thing', column: 'done', position: 0 },
        ],
      }),
    );

    await run('card', 'list');

    expect(logSpy).toHaveBeenCalledExactlyOnceWith(
      ['- [doing] Design  (aaaaaaaa)', '- [doing] Deploy  (dddddddd)', '- [done] Done thing  (cccccccc)'].join('\n'),
    );
  });

  it('joins variadic words and defaults the column to todo for `card add`', async () => {
    await run('card', 'add', 'ship', 'it');

    expect(h.api.addCard).toHaveBeenCalledExactlyOnceWith({ title: 'ship it', board: 'personal', column: 'todo' });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('added: ship it [todo#0] (card-123)');
  });

  it('passes the explicit --column to `card add`', async () => {
    await run('card', 'add', '--column', 'doing', 'ship', 'it');
    expect(h.api.addCard).toHaveBeenCalledExactlyOnceWith({ title: 'ship it', board: 'personal', column: 'doing' });
  });

  it('passes an explicit --board to `card add`', async () => {
    await run('card', 'add', '--board', 'team', 'ship', 'it');
    expect(h.api.addCard).toHaveBeenCalledExactlyOnceWith({ title: 'ship it', board: 'team', column: 'todo' });
  });

  it('adds a team card into the todo column and reports where it landed', async () => {
    h.api.addCard.mockResolvedValue(
      ok({ card: { id: 'team-1234ab', title: 'ship it', column: 'todo', position: 0 } }),
    );

    await run('card', 'add', '--board', 'team', 'ship', 'it');

    expect(h.api.addCard).toHaveBeenCalledExactlyOnceWith({ title: 'ship it', board: 'team', column: 'todo' });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('added: ship it [todo#0] (team-123)');
    expect(process.exitCode).toBe(0);
  });

  it('surfaces a rejected team move as a validation envelope (exit 2) naming the broken rule', async () => {
    h.api.moveCard.mockResolvedValue(
      err(appError('validation', 'Move blocked by rule "done-only-from-review"', {
        rule: 'done-only-from-review',
      })),
    );

    await run('--json', 'card', 'move', 'team-1234ab', '--board', 'team', '--to', 'done');

    expect(h.api.moveCard).toHaveBeenCalledExactlyOnceWith({
      cardId: 'team-1234ab',
      board: 'team',
      toColumn: 'done',
      toIndex: Number.MAX_SAFE_INTEGER,
    });
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', details: { rule: 'done-only-from-review' } });
    expect(process.exitCode).toBe(2);
  });

  it('walks the legal team chain todo -> in-dev -> review -> done, each move exiting 0', async () => {
    for (const column of ['in-dev', 'review', 'done'] as const) {
      h.api.moveCard.mockResolvedValue(
        ok({ card: { id: 'team-1234ab', title: 'ship it', column, position: 0 } }),
      );

      await run('card', 'move', 'team-1234ab', '--board', 'team', '--to', column);

      expect(h.api.moveCard).toHaveBeenLastCalledWith({
        cardId: 'team-1234ab',
        board: 'team',
        toColumn: column,
        toIndex: Number.MAX_SAFE_INTEGER,
      });
      expect(process.exitCode).toBe(0);
    }
  });

  it('rejects an unknown --board locally (validation, exit 2) without calling the API', async () => {
    await run('--json', 'card', 'add', '--board', 'nope', 'ship', 'it');
    expect(h.api.addCard).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
  });

  it('moves a card to the end of a column when --index is omitted', async () => {
    await run('card', 'move', 'card-1234abcd', '--to', 'doing');

    expect(h.api.moveCard).toHaveBeenCalledExactlyOnceWith({
      cardId: 'card-1234abcd',
      board: 'personal',
      toColumn: 'doing',
      toIndex: Number.MAX_SAFE_INTEGER,
    });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('moved: ship it -> [doing#1] (card-123)');
  });

  it('passes an explicit --index to `card move`', async () => {
    await run('card', 'move', 'card-1234abcd', '--to', 'doing', '--index', '0');
    expect(h.api.moveCard).toHaveBeenCalledExactlyOnceWith({
      cardId: 'card-1234abcd',
      board: 'personal',
      toColumn: 'doing',
      toIndex: 0,
    });
  });

  it('passes an explicit --board to `card move`', async () => {
    h.api.moveCard.mockResolvedValue(
      ok({ card: { id: 'card-123', title: 'ship it', column: 'in-dev', position: 0 } }),
    );
    await run('card', 'move', 'card-1234abcd', '--board', 'team', '--to', 'in-dev');
    expect(h.api.moveCard).toHaveBeenCalledExactlyOnceWith({
      cardId: 'card-1234abcd',
      board: 'team',
      toColumn: 'in-dev',
      toIndex: Number.MAX_SAFE_INTEGER,
    });
  });

  it('rejects a non-integer --index locally (validation, exit 2) without calling the API', async () => {
    await run('--json', 'card', 'move', 'card-1234abcd', '--to', 'doing', '--index', 'abc');

    expect(h.api.moveCard).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
  });

  it('maps an unauthorized `card list` to exit code 3', async () => {
    h.api.listCards.mockResolvedValue(err(appError('unauthorized', 'login first')));

    await run('--json', 'card', 'list');

    expect(soleJson()).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(process.exitCode).toBe(3);
  });
});

describe('domain commands', () => {
  const records: RequiredDnsRecord[] = [
    {
      type: 'TXT',
      name: '_vercel.example.com',
      value: 'vc-domain-verify=shop.example.com,abc123',
      purpose: 'ownership-verification',
    },
    {
      type: 'CNAME',
      name: 'shop.example.com',
      value: 'cname.vercel-dns.com',
      purpose: 'pointing',
    },
  ];

  it('prints the required DNS records after domain add', async () => {
    h.api.addDomain.mockResolvedValue(
      ok({
        domain: {
          id: 'domain-1',
          tenantId: 'tenant-1',
          domain: 'shop.example.com',
          kind: 'custom',
          verified: false,
        },
        requiredDnsRecords: records,
      }),
    );

    await run('domain', 'add', 'shop.example.com');

    expect(logSpy).toHaveBeenCalledExactlyOnceWith(
      [
        'attached: shop.example.com (pending)',
        '',
        'Configure these DNS records',
        'TXT  _vercel.example.com  vc-domain-verify=shop.example.com,abc123',
        '  Purpose: ownership-verification',
        'CNAME  shop.example.com  cname.vercel-dns.com',
        '  Purpose: pointing',
      ].join('\n'),
    );
    expect(process.exitCode).toBe(0);
  });

  it('carries requiredDnsRecords verbatim in domain check JSON', async () => {
    h.api.checkDomain.mockResolvedValue(
      ok({
        domain: {
          id: 'domain-1',
          tenantId: 'tenant-1',
          domain: 'shop.example.com',
          kind: 'custom',
          verified: false,
        },
        check: { resolved: false, detail: 'DNS is pending' },
        requiredDnsRecords: records,
      }),
    );

    await run('--json', 'domain', 'check', 'shop.example.com');

    expect(soleJson()).toMatchObject({
      ok: true,
      data: { requiredDnsRecords: records },
    });
    expect(process.exitCode).toBe(0);
  });
});

describe('--json envelope', () => {
  it('prints exactly one success envelope on stdout', async () => {
    await run('--json', 'health');

    expect(soleJson()).toEqual({
      ok: true,
      data: { status: 'ok', database: 'up', version: '1.2.3', sha: 'cafe1234' },
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it('prints exactly one error envelope on stdout for a failing call', async () => {
    h.api.me.mockResolvedValue(err(appError('unauthorized', 'Login required')));

    await run('--json', 'whoami');

    expect(soleJson()).toEqual(toProblem({ code: 'unauthorized', message: 'Login required' }, { instance: 'urn:taskoid:cli', requestId: expect.any(String) }));
  });
});

describe('fatal config protocol', () => {
  it('emits exactly one internal envelope (exit 10) on stdout for a corrupted config under --json', async () => {
    h.loadError = new Error(
      'taskoid: invalid ~/.config/taskoid/config.json: malformed JSON',
    );

    await run('--json', 'health');

    expect(h.api.health).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'internal',
        detail: 'taskoid: invalid ~/.config/taskoid/config.json: malformed JSON', });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(10);
  });

  it('prints one human error line (exit 10) for a corrupted config without --json', async () => {
    h.loadError = new Error(
      'taskoid: invalid ~/.config/taskoid/config.json: malformed JSON',
    );

    await run('health');

    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledExactlyOnceWith(
      'error(internal): taskoid: invalid ~/.config/taskoid/config.json: malformed JSON',
    );
    expect(process.exitCode).toBe(10);
  });
});

describe('exit-code mapping', () => {
  it('maps an unauthorized client error to exit code 3', async () => {
    h.api.me.mockResolvedValue(err(appError('unauthorized', 'nope')));

    await run('--json', 'whoami');

    expect(process.exitCode).toBe(3);
  });

  it('maps a not_found client error to exit code 5', async () => {
    h.api.listTodos.mockResolvedValue(err(appError('not_found', 'gone')));

    await run('todo', 'list');

    expect(process.exitCode).toBe(5);
    expect(errorSpy).toHaveBeenCalledExactlyOnceWith('error(not_found): gone');
  });

  it('maps a validation client error to exit code 2', async () => {
    h.api.addTodo.mockResolvedValue(err(appError('validation', 'title required')));

    await run('todo', 'add', 'x');

    expect(process.exitCode).toBe(2);
  });
});

describe('auth commands persist the session token', () => {
  it('saves the token returned by login', async () => {
    h.auth.signIn.mockResolvedValue(ok({ token: 'sess-tok', twoFactorRedirect: false }));

    await run('login', '--email', 'demo@x', '--password', 'pw');

    expect(h.auth.signIn).toHaveBeenCalledExactlyOnceWith({ email: 'demo@x', password: 'pw' });
    expect(h.saved).toEqual([
      singleProfile('http://localhost:46317', 'sess-tok', null),
    ]);
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('signed in as demo@x');
    expect(process.exitCode).toBe(0);
  });

  it('reports an internal error and saves nothing when login returns no token', async () => {
    h.auth.signIn.mockResolvedValue(ok({ token: null, twoFactorRedirect: false }));

    await run('--json', 'login', '--email', 'demo@x', '--password', 'pw');

    expect(soleJson()).toMatchObject({ ok: false, code: 'internal' });
    expect(h.saved).toHaveLength(0);
    expect(process.exitCode).toBe(10);
  });

  it('saves the token returned by register', async () => {
    h.auth.signUp.mockResolvedValue(ok({ token: 'reg-tok', twoFactorRedirect: false }));

    await run('register', '--name', 'Ada', '--email', 'ada@x', '--password', 'pw');

    expect(h.auth.signUp).toHaveBeenCalledExactlyOnceWith({ name: 'Ada', email: 'ada@x', password: 'pw' });
    expect(h.saved).toEqual([
      singleProfile('http://localhost:46317', 'reg-tok', null),
    ]);
  });

  it('writes a login token only under the explicitly active origin', async () => {
    h.config = {
      version: 2,
      currentOrigin: 'https://stored.example',
      profiles: {
        'https://stored.example': { token: 'stored-token', tenant: 'stored' },
        'https://active.example': { token: 'old-active-token', tenant: 'active' },
      },
    };

    await run(
      '--api-url',
      'https://active.example/path',
      'login',
      '--email',
      'demo@x',
      '--password',
      'pw',
    );

    expect(h.saved).toEqual([
      {
        version: 2,
        currentOrigin: 'https://active.example',
        profiles: {
          'https://stored.example': { token: 'stored-token', tenant: 'stored' },
          'https://active.example': { token: 'sess-tok', tenant: 'active' },
        },
      },
    ]);
  });

  it('writes a repo-default login token under the dev origin without moving currentOrigin', async () => {
    h.repoDetected = true;
    h.config = {
      version: 2,
      currentOrigin: 'https://stored.example',
      profiles: {
        'https://stored.example': { token: 'stored-token', tenant: 'stored' },
      },
    };

    await run('login', '--email', 'demo@x', '--password', 'pw');

    expect(h.saved).toEqual([
      {
        version: 2,
        currentOrigin: 'https://stored.example',
        profiles: {
          'https://stored.example': { token: 'stored-token', tenant: 'stored' },
          'http://localhost:46317': { token: 'sess-tok', tenant: null },
        },
      },
    ]);
  });

  it('revokes the session server-side then clears the stored token on logout', async () => {
    h.config = singleProfile('http://localhost:46317', 'existing', 'acme');

    await run('logout');

    expect(h.auth.signOut).toHaveBeenCalledTimes(1);
    expect(h.saved).toEqual([
      singleProfile('http://localhost:46317', null, 'acme'),
    ]);
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('signed out');
  });

  it('surfaces a failed server sign-out (and still clears the local token)', async () => {
    h.config = singleProfile('http://localhost:46317', 'existing', 'acme');
    h.auth.signOut.mockResolvedValue(err(appError('internal', 'sign-out failed')));

    await run('--json', 'logout');

    expect(h.auth.signOut).toHaveBeenCalledTimes(1);
    expect(soleJson()).toMatchObject({ ok: false, code: 'internal' });
    expect(h.saved).toEqual([
      singleProfile('http://localhost:46317', null, 'acme'),
    ]);
    expect(process.exitCode).toBe(10);
  });
});

describe('a config that changes while a command runs', () => {
  const origin = 'http://localhost:46317';
  const other = 'https://other.example';
  const oauthFor = (issuer: string, name: string): NonNullable<CliProfile['oauth']> => ({
    accessToken: `tkat_${name}`, refreshToken: `tkrt_${name}`, expiresAt: '2099-01-01T00:00:00.000Z', clientId: 'taskoid-cli',
    issuer, resource: issuer, scopes: ['tasks:read'], tokenEndpoint: `${issuer}/oauth/token`, revocationEndpoint: null,
  });
  const before = (): CliConfig => ({
    version: 2,
    currentOrigin: origin,
    profiles: {
      [origin]: { token: 'old-token', tenant: 'acme' },
      [other]: { token: null, tenant: 'beta', oauth: oauthFor(other, 'before') },
    },
  });
  const rotatedElsewhere = (): CliProfile => ({ token: null, tenant: 'beta', oauth: oauthFor(other, 'rotated') });
  const change = (profiles: CliConfig['profiles'], currentOrigin = origin): void => {
    h.config = { version: 2, currentOrigin, profiles: { ...h.config.profiles, ...profiles } };
  };
  const apiToken = formatApiToken({ env: 'live', selector: 'a'.repeat(24), secret: 'b'.repeat(43) });
  const membership = { tenant: { slug: 'gamma', name: 'Gamma' }, staffRole: 'owner' };

  beforeEach(() => {
    h.config = before();
  });

  it.each<[string, string[], () => void, CliProfile]>([
    ['login', ['login', '--email', 'demo@x', '--password', 'pw'], () => h.auth.signIn.mockImplementation(() => {
      change({ [other]: rotatedElsewhere() });
      return Promise.resolve(ok({ token: 'new-token' }));
    }), { token: 'new-token', tenant: 'acme' }],
    ['register', ['register', '--name', 'Ada', '--email', 'ada@x', '--password', 'pw'], () => h.auth.signUp.mockImplementation(() => {
      change({ [other]: rotatedElsewhere() });
      return Promise.resolve(ok({ token: 'new-token' }));
    }), { token: 'new-token', tenant: 'acme' }],
    ['logout', ['logout'], () => h.auth.signOut.mockImplementation(() => {
      change({ [other]: rotatedElsewhere() });
      return Promise.resolve(ok(undefined));
    }), { token: null, tenant: 'acme' }],
    ['tenant switch', ['tenant', 'switch', 'gamma'], () => h.api.listTenants.mockImplementation(() => {
      change({ [other]: rotatedElsewhere() });
      return Promise.resolve(ok({ tenants: [membership] }));
    }), { token: 'old-token', tenant: 'gamma' }],
    ['account change-password', ['account', 'change-password', '--current-password', 'old-pass', '--new-password', 'new-pass'], () => h.auth.changePassword.mockImplementation(() => {
      change({ [other]: rotatedElsewhere() });
      h.onToken?.('new-token');
      return Promise.resolve(ok(undefined));
    }), { token: 'new-token', tenant: 'acme' }],
  ])('%s keeps the tokens another process rotated in another profile', async (_name, argv, arrange, active) => {
    arrange();
    await run(...argv);
    expect(process.exitCode).toBe(0);
    expect(h.saved).toEqual([{ version: 2, currentOrigin: origin, profiles: { [origin]: active, [other]: rotatedElsewhere() } }]);
  });

  it('login keeps an origin selected by a parallel origin use', async () => {
    h.auth.signIn.mockImplementation(() => {
      change({}, other);
      return Promise.resolve(ok({ token: 'new-token' }));
    });
    await run('login', '--email', 'demo@x', '--password', 'pw');
    expect(h.saved.at(-1)).toMatchObject({ currentOrigin: other, profiles: { [origin]: { token: 'new-token' } } });
  });

  it('login replaces an OAuth sign-in that landed in the same profile meanwhile', async () => {
    h.auth.signIn.mockImplementation(() => {
      change({ [origin]: { token: null, tenant: 'acme', oauth: oauthFor(origin, 'parallel') } });
      return Promise.resolve(ok({ token: 'new-token' }));
    });
    await run('login', '--email', 'demo@x', '--password', 'pw');
    expect(h.saved.at(-1)?.profiles[origin]).toEqual({ token: 'new-token', tenant: 'acme', oauth: null });
  });

  it.each<[string, CliProfile]>([
    ['session', { token: 'newer-token', tenant: 'acme' }],
    ['OAuth', { token: null, tenant: 'acme', oauth: oauthFor(origin, 'newer') }],
  ])('logout keeps a newer %s sign-in it did not revoke, and says so', async (_kind, newer) => {
    h.auth.signOut.mockImplementation(() => {
      change({ [origin]: newer });
      return Promise.resolve(ok(undefined));
    });
    await run('--json', 'logout');
    expect(h.saved).toEqual([]);
    expect(soleJson()).toMatchObject({ ok: false, code: 'conflict', detail: expect.stringContaining('newer sign-in was kept') });
  });

  it('logout succeeds when a parallel logout already cleared the profile', async () => {
    h.auth.signOut.mockImplementation(() => {
      change({ [origin]: { token: null, tenant: 'acme' } });
      return Promise.resolve(ok(undefined));
    });
    await run('--json', 'logout');
    expect(soleJson()).toEqual({ ok: true, data: { loggedOut: true } });
  });

  it('change-password keeps a newer sign-in instead of its rotated token', async () => {
    h.auth.changePassword.mockImplementation(() => {
      change({ [origin]: { token: 'newer-token', tenant: 'acme' } });
      h.onToken?.('rotated-token');
      return Promise.resolve(ok(undefined));
    });
    await run('account', 'change-password', '--current-password', 'old-pass', '--new-password', 'new-pass');
    expect(h.saved).toEqual([]);
    expect(process.exitCode).toBe(0);
  });

  describe('while another process holds the lock', () => {
    const holdLock = (): void => {
      h.lockTimeoutMs = 40;
      const path = join(testHome, '.config', 'taskoid', 'oauth-refresh.lock');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'another process');
    };

    it.each<[string, string[], () => void, string]>([
      ['a session logout', ['logout'], () => undefined, 'config file was not changed'],
      ['an API token logout', ['logout'], () => change({ [origin]: { token: apiToken, tenant: 'acme' } }), 'config file was not changed'],
      ['an OAuth logout', ['logout'], () => change({ [origin]: { token: null, tenant: 'acme', oauth: oauthFor(origin, 'held') } }), 'config file was not changed'],
      ['a login', ['login', '--email', 'demo@x', '--password', 'pw'], () => undefined, 'config file was not changed'],
      ['an API token login', ['login', '--token-env', 'TEST_API_TOKEN'], () => vi.stubEnv('TEST_API_TOKEN', apiToken), 'config file was not changed'],
      ['a registration', ['register', '--name', 'Ada', '--email', 'ada@x', '--password', 'pw'], () => undefined, 'The account was created'],
      ['a tenant switch', ['tenant', 'switch', 'gamma'], () => h.api.listTenants.mockResolvedValue(ok({ tenants: [membership] })), 'config file was not changed'],
      ['an origin selection', ['origin', 'use', other], () => undefined, 'config file was not changed'],
      ['a password change', ['account', 'change-password', '--current-password', 'old-pass', '--new-password', 'new-pass'], () => h.auth.changePassword.mockImplementation(() => {
        h.onToken?.('rotated-token');
        return Promise.resolve(ok(undefined));
      }), 'The password was changed'],
    ])('%s stops after a bounded wait with one clear error', async (_name, argv, arrange, message) => {
      arrange();
      holdLock();
      await run('--json', ...argv);
      expect(soleJson()).toMatchObject({ ok: false, code: 'unavailable', detail: expect.stringContaining(message) });
      expect(process.exitCode).toBe(8);
      expect(h.saved).toEqual([]);
      expect(readFileSync(lockFile(), 'utf8')).toBe('another process');
    });
  });
});

describe('account change-password', () => {
  it('forwards both passwords and emits one JSON success envelope', async () => {
    await run(
      '--json',
      'account',
      'change-password',
      '--current-password',
      'demo-taskoid-1234',
      '--new-password',
      'changed-pass-1234',
      '--sign-out-other-sessions',
    );

    expect(h.auth.changePassword).toHaveBeenCalledExactlyOnceWith({
      currentPassword: 'demo-taskoid-1234',
      newPassword: 'changed-pass-1234',
      revokeOtherSessions: true,
    });
    expect(soleJson()).toEqual({
      ok: true,
      data: { changed: true, revokedOtherSessions: true },
    });
    expect(process.exitCode).toBe(0);
  });

  it('maps a wrong current password to the validation exit code', async () => {
    h.auth.changePassword.mockResolvedValue(err(appError('validation', 'Invalid password')));

    await run(
      '--json',
      'account',
      'change-password',
      '--current-password',
      'wrong-password',
      '--new-password',
      'changed-pass-1234',
    );

    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
  });
});

describe('CLI boundary validation', () => {
  it('rejects an empty --email at the CLI boundary (validation, exit 2) without calling auth', async () => {
    await run('--json', 'login', '--email', '', '--password', 'pw');

    expect(h.auth.signIn).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
  });
});

describe('Commander parse-failure protocol', () => {
  it('emits one validation envelope (exit 2) for `--json login` with missing options', async () => {
    await run('--json', 'login');

    expect(h.auth.signIn).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
  });

  it('emits one validation envelope (exit 2) for an unknown subcommand in --json mode', async () => {
    await run('--json', 'bogus-command');

    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
  });

  it('emits a single clean human error line (exit 2) for a missing option without --json', async () => {
    await run('login', '--email', 'demo@x');

    expect(h.auth.signIn).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('error(validation)');
    expect(process.exitCode).toBe(2);
  });
});

describe('global option validation', () => {
  it('rejects a non-URL --api-url with a validation envelope (exit 2) before any client call', async () => {
    await run('--json', '--api-url', 'not a url', 'health');

    expect(h.api.health).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
  });

  it('rejects a non-slug --tenant with a validation envelope (exit 2) before any client call', async () => {
    await run('--json', '--tenant', 'Not A Slug', 'health');

    expect(h.api.health).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
  });
});

describe('tenant switch', () => {
  it('stores the slug when it matches an administered tenant', async () => {
    h.api.listTenants.mockResolvedValue(
      ok({ tenants: [{ tenant: { slug: 'acme', name: 'Acme' }, staffRole: 'owner' }], canCreateTenant: true }),
    );

    await run('tenant', 'switch', 'acme');

    expect(h.saved).toEqual([
      singleProfile('http://localhost:46317', null, 'acme'),
    ]);
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('active tenant: Acme (acme)');
  });

  it('emits a not_found error (exit 5) and saves nothing for an unknown slug', async () => {
    h.api.listTenants.mockResolvedValue(ok({ tenants: [], canCreateTenant: true }));

    await run('--json', 'tenant', 'switch', 'ghost');

    expect(soleJson()).toMatchObject({ ok: false, code: 'not_found' });
    expect(h.saved).toHaveLength(0);
    expect(process.exitCode).toBe(5);
  });

  it('propagates a failed tenant listing without saving', async () => {
    h.api.listTenants.mockResolvedValue(err(appError('unauthorized', 'login first')));

    await run('--json', 'tenant', 'switch', 'acme');

    expect(soleJson()).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(h.saved).toHaveLength(0);
    expect(process.exitCode).toBe(3);
  });
});

describe('global options feed the client and auth adapter', () => {
  it('honours --api-url and --tenant overrides and builds request headers', async () => {
    h.config = {
      version: 2,
      currentOrigin: 'http://localhost:46317',
      profiles: {
        'http://localhost:46317': { token: 'local-token', tenant: null },
        'https://override.test': { token: 'override-token', tenant: 'stored-override' },
      },
    };

    await run('--api-url', 'https://override.test', '--tenant', 'acme', 'health');

    expect(h.apiOptions?.baseUrl).toBe('https://override.test');
    expect(h.authBaseUrl).toBe('https://override.test');
    expect(h.apiOptions?.headers?.()).toEqual({
      'Idempotency-Key': expect.stringMatching(/^[0-9a-f-]{36}$/), 'Taskoid-Source': 'cli', 'Taskoid-Host': hostname(),
      authorization: 'Bearer override-token',
      'x-tenant': 'acme',
    });
  });

  it('honours env overrides below flags and reads that origin profile', async () => {
    h.config = {
      version: 2,
      currentOrigin: 'https://stored.example',
      profiles: {
        'https://stored.example': { token: 'stored-token', tenant: 'stored' },
        'https://env.example': { token: 'env-token', tenant: 'env-stored' },
      },
    };
    process.env['TASKOID_API_URL'] = 'https://env.example/api';
    process.env['TASKOID_TENANT'] = 'env-tenant';

    await run('health');

    expect(h.apiOptions?.baseUrl).toBe('https://env.example/api');
    expect(h.apiOptions?.headers?.()).toEqual({
      'Idempotency-Key': expect.stringMatching(/^[0-9a-f-]{36}$/), 'Taskoid-Source': 'cli', 'Taskoid-Host': hostname(),
      authorization: 'Bearer env-token',
      'x-tenant': 'env-tenant',
    });
  });

  it('falls back to the stored config and omits auth/tenant headers when unset', async () => {
    h.config = singleProfile('http://cfg-url', null, null);

    await run('health');

    expect(h.apiOptions?.baseUrl).toBe('http://cfg-url');
    expect(h.apiOptions?.headers?.()).toEqual({
      'Idempotency-Key': expect.stringMatching(/^[0-9a-f-]{36}$/), 'Taskoid-Source': 'cli', 'Taskoid-Host': hostname(),});
  });

  it('stores the token a password change puts in place of the used one', async () => {
    h.config = singleProfile('http://cfg-url', 'used-token', null);
    h.auth.changePassword.mockImplementation(() => {
      h.onToken?.('rotated-token');
      return Promise.resolve(ok(undefined));
    });

    await run('account', 'change-password', '--current-password', 'old-pass', '--new-password', 'new-pass');

    expect(h.saved).toEqual([
      singleProfile('http://cfg-url', 'rotated-token', null),
    ]);
  });
});

describe('Tailscale profiles', () => {
  const origin = 'https://service.example-tailnet.ts.net';
  const nativeProfile = { token: 'previous-session', tenant: null, authMode: 'tailscale-single-owner' } as const;

  it('stores the auth mode per origin without a network call', async () => {
    h.config = singleProfile(origin, nativeProfile.token, null);
    await run('--json', 'origin', 'use', origin, '--auth-mode', 'tailscale-single-owner');
    expect(h.saved).toEqual([{ version: 2, currentOrigin: origin, profiles: { [origin]: nativeProfile } }]);
    expect(soleJson()).toMatchObject({ ok: true, data: { origin, authMode: 'tailscale-single-owner' } });
  });

  it('uses attribution flags before env and never sends the saved bearer token', async () => {
    h.config = { version: 2, currentOrigin: origin, profiles: { [origin]: nativeProfile } };
    vi.stubEnv('TASKOID_ACTOR', 'other');
    vi.stubEnv('TASKOID_SESSION', 'invalid session');
    try {
      await run('--json', '--actor', 'human', '--session', 'run/XYZ', 'label', 'create', 'Example');
      expect(h.apiOptions?.writeAttribution).toEqual({ actor: 'human', host: hostname().replace(/[^\x21-\x7e]/g, '').slice(0, 255), session: 'run/XYZ' });
      expect(h.apiOptions?.headers?.()).not.toHaveProperty('authorization');
      expect(h.api.addLabel).toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses password sign-in on a native profile', async () => {
    h.config = { version: 2, currentOrigin: origin, profiles: { [origin]: nativeProfile } };
    await run('--json', 'login', '--email', 'fixture@example.test', '--password', 'fixture-password');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: expect.stringContaining('Tailscale Serve') });
    expect(process.exitCode).toBe(2);
    expect(h.auth.signIn).not.toHaveBeenCalled();
  });
});

describe('ztab transport', () => {
  const origin = 'https://taskoid.example.com';
  const transport = 'ztab:example-pool/taskoid';
  const brokerProfile = { token: null, tenant: 'acme', transport };

  afterEach(() => { vi.unstubAllEnvs(); });

  it('sends every client through the broker and never adds the stored token', async () => {
    h.config = { version: 2, currentOrigin: origin, profiles: { [origin]: { ...brokerProfile, token: 'stale-token' } } };
    await run('--json', 'label', 'create', 'Example');
    expect(h.clientOptions.map((options) => typeof options.fetchImpl)).toEqual(['function', 'function']);
    expect(h.apiOptions?.headers?.()).toEqual({
      'Idempotency-Key': expect.any(String), 'Taskoid-Source': 'cli', 'Taskoid-Host': expect.any(String), 'x-tenant': 'acme',
    });
  });

  it('reads the transport from the environment, where none selects a direct connection', async () => {
    h.config = singleProfile(origin, 'stored-token', null);
    vi.stubEnv('TASKOID_TRANSPORT', transport);
    await run('--json', 'label', 'create', 'Example');
    expect(h.apiOptions?.headers?.()).not.toHaveProperty('authorization');

    h.config = { version: 2, currentOrigin: origin, profiles: { [origin]: brokerProfile } };
    h.apiOptions = null;
    vi.stubEnv('TASKOID_TRANSPORT', 'none');
    await run('--json', 'label', 'create', 'Example');
    expect(h.apiOptions).not.toHaveProperty('fetchImpl');
  });

  it('refuses an invalid transport instead of connecting directly', async () => {
    vi.stubEnv('TASKOID_TRANSPORT', 'curl');
    await run('--json', 'health');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', details: { fieldErrors: { TASKOID_TRANSPORT: [expect.stringContaining('ztab:<pool>/<secret>')] } } });
    expect(h.api.health).not.toHaveBeenCalled();
  });

  it.each([
    ['login', '--email', 'demo@example.com', '--password', 'example'], ['logout'], ['login-link', '--email', 'demo@example.com'],
    ['token', 'create', '--name', 'ci', '--scope', 'tasks:read'], ['token', 'rotate', 'pat_example'],
  ])('says that %s cannot work through a broker', async (...args) => {
    h.config = { version: 2, currentOrigin: origin, profiles: { [origin]: brokerProfile } };
    await run('--json', ...args);
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: expect.stringContaining('ztab, which holds the API token') });
    expect(process.exitCode).toBe(2);
    expect(h.saved).toEqual([]);
  });

  describe('in the Taskoid checkout, which selects the local dev server', () => {
    const local = 'http://localhost:46317';

    beforeEach(() => {
      h.repoDetected = true;
      h.config = { version: 2, currentOrigin: origin, profiles: { [origin]: brokerProfile, [local]: { token: 'local-token', tenant: null } } };
    });

    it.each([[['label', 'create', 'Example']], [['health']], [['login', '--email', 'demo@example.com', '--password', 'example']]])('refuses %j instead of dropping the broker', async (args) => {
      await run('--json', ...args);
      expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: expect.stringContaining(`--origin ${origin} to use the broker or --origin ${local}`) });
      expect(process.exitCode).toBe(2);
      expect(h.clientOptions).toEqual([]);
      expect(h.saved).toEqual([]);
    });

    it('follows an origin or a transport that the caller names', async () => {
      await run('--json', '--origin', origin, 'label', 'create', 'Example');
      expect(h.apiOptions).toMatchObject({ baseUrl: origin, fetchImpl: expect.any(Function) });
      h.apiOptions = null;
      await run('--json', '--origin', local, 'label', 'create', 'Example');
      expect(h.apiOptions).toMatchObject({ baseUrl: local });
      expect(h.apiOptions).not.toHaveProperty('fetchImpl');
      h.apiOptions = null;
      vi.stubEnv('TASKOID_TRANSPORT', transport);
      await run('--json', 'label', 'create', 'Example');
      expect(h.apiOptions).toMatchObject({ baseUrl: local, fetchImpl: expect.any(Function) });
    });

    it('still lists and selects origins, which sends nothing', async () => {
      await run('origin', 'list');
      expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining(`transport=${transport}`));
      await run('origin', 'use', local);
      expect(h.saved.at(-1)?.currentOrigin).toBe(local);
    });
  });

  it('stores, lists and clears the transport of a profile', async () => {
    h.config = singleProfile(origin, null, 'acme');
    await run('origin', 'use', origin, '--transport', transport);
    expect(h.saved.at(-1)?.profiles[origin]).toEqual(brokerProfile);
    expect(logSpy).toHaveBeenLastCalledWith(`active origin: ${origin} through ${transport}`);

    h.config = { version: 2, currentOrigin: origin, profiles: { [origin]: brokerProfile } };
    await run('origin', 'list');
    expect(logSpy).toHaveBeenLastCalledWith(`* ${origin}\ttoken=absent\ttenant=acme\ttransport=${transport}`);
    await run('origin', 'use', origin, '--transport', 'none');
    expect(h.saved.at(-1)?.profiles[origin]?.transport).toBeUndefined();
  });

  it('refuses to select a broker while the profile still stores a credential', async () => {
    h.config = singleProfile(origin, 'stored-token', null);
    await run('--json', 'origin', 'use', origin, '--transport', transport);
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: expect.stringContaining('logout') });
    expect(h.saved).toEqual([]);
  });
});

describe('origin commands', () => {
  it('lists origins without exposing token values', async () => {
    h.config = {
      version: 2,
      currentOrigin: 'https://two.example',
      profiles: {
        'https://two.example': { token: 'secret-two', tenant: 'two' },
        'https://one.example': { token: null, tenant: null },
      },
    };

    await run('--json', 'origin', 'list');

    expect(soleJson()).toEqual({
      ok: true,
      data: {
        origins: [
          {
            origin: 'https://one.example',
            current: false,
            hasToken: false,
            tenant: null,
          },
          {
            origin: 'https://two.example',
            current: true,
            hasToken: true,
            tenant: 'two',
          },
        ],
      },
    });
    expect(logSpy.mock.calls.flat().join(' ')).not.toContain('secret-two');
  });

  it('selects a canonical origin without making an API call', async () => {
    h.config = singleProfile('https://one.example', 'one-token', 'one');

    await run('origin', 'use', 'HTTPS://TWO.example:443/path');

    expect(h.saved).toEqual([
      {
        version: 2,
        currentOrigin: 'https://two.example',
        profiles: {
          'https://one.example': { token: 'one-token', tenant: 'one' },
          'https://two.example': { token: null, tenant: null },
        },
      },
    ]);
    expect(h.api.health).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledExactlyOnceWith(
      'active origin: https://two.example',
    );
  });
});

describe('public surface (no session)', () => {
  it('discovers the version then fetches the profile keyed on it', async () => {
    await run('--json', 'public', 'profile', 'acme');

    expect(h.api.publicTenantDiscovery).toHaveBeenCalledWith('acme');
    expect(h.api.publicTenantProfile).toHaveBeenCalledWith('acme', 'v1abc');
    expect(soleJson()).toMatchObject({
      ok: true,
      data: { slug: 'acme', displayName: 'Acme Corp' },
    });
    expect(process.exitCode).toBe(0);
  });

  it('rejects a non-slug tenant before any call (validation, exit 2)', async () => {
    await run('--json', 'public', 'profile', 'Not A Slug');

    expect(h.api.publicTenantDiscovery).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
  });

  it('surfaces a discovery error without fetching the profile', async () => {
    h.api.publicTenantDiscovery.mockResolvedValue(err(appError('not_found', 'no profile')));

    await run('--json', 'public', 'profile', 'ghost');

    expect(h.api.publicTenantProfile).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'not_found' });
    expect(process.exitCode).toBe(5);
  });
});


describe('CLI problem JSON goldens', () => {
  it.each([
    { code: 'validation', status: 400, exit: 2 },
    { code: 'unauthorized', status: 401, exit: 3 },
    { code: 'not_found', status: 404, exit: 5 },
  ] as const)('preserves the $code problem and exits $exit', async ({ code, status, exit }) => {
    const problem = {
      type: `https://github.com/coderoadpl/taskoid/blob/main/docs/errors.md#${code}`,
      title: code.replaceAll('_', ' '), status, detail: 'Server detail', instance: '/api/me',
      ok: false as const, code, requestId: 'server-request-123', retryable: false,
      details: { fields: ['title'] },
    };
    h.api.me.mockResolvedValue(err({ ...problem, message: problem.detail }));
    await run('--json', 'whoami');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith(JSON.stringify(problem, null, 2));
    expect(soleJson()).toEqual(problem);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(exit);
  });
});

describe('v1 CLI write metadata', () => {
  it('generates a fresh key per invocation and honors an explicit retry key', async () => {
    const currentHeaders = () => h.apiOptions?.headers?.();
    await run('task', 'add', 'First');
    const first = currentHeaders()?.['Idempotency-Key'];
    h.apiOptions = null;
    await run('task', 'add', 'Second');
    const second = currentHeaders()?.['Idempotency-Key'];
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
    h.apiOptions = null;
    await run('--idempotency-key', 'retry-key', 'task', 'add', 'First');
    expect(currentHeaders()).toMatchObject({ 'Idempotency-Key': 'retry-key', 'Taskoid-Source': 'cli', 'Taskoid-Host': hostname() });
  });
  it('rejects invalid idempotency keys before transport', async () => {
    await run('--json', '--idempotency-key', 'bad key', 'task', 'add', 'Denied');
    expect(h.api.createTask).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ code: 'validation', status: 400 });
  });
  it('shows the next audit cursor in human-readable output', async () => {
    h.api.listAudit.mockResolvedValue(ok({ items: [{ seq: '1', action: 'task.create', entityId: 'tsk-first' }], nextCursor: 'seq_1' }));
    await run('audit', 'list');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('1 task.create tsk-first\nmore: taskoid audit list --cursor seq_1');
  });
  it('collects audit events beyond the first 50 and honors the initial cursor', async () => {
    const items = Array.from({ length: 50 }, (_, index) => ({ seq: String(index + 2), action: 'task.create', entityId: 'tsk-' + index }));
    h.api.listAudit.mockResolvedValueOnce(ok({ items, nextCursor: 'seq_1f' }))
      .mockResolvedValueOnce(ok({ items: [{ seq: '52', action: 'task.create', entityId: 'tsk-new' }], nextCursor: null }));
    await run('--json', 'audit', 'list', '--all', '--cursor', 'seq_1');
    expect(h.api.listAudit.mock.calls).toEqual([[{ cursor: 'seq_1', limit: 50 }], [{ cursor: 'seq_1f', limit: 50 }]]);
    expect(soleJson()).toMatchObject({ ok: true, data: { items: [...items, { seq: '52', action: 'task.create', entityId: 'tsk-new' }], nextCursor: null } });
  });
  it('does not emit partial audit data when a later page fails', async () => {
    h.api.listAudit.mockResolvedValueOnce(ok({ items: [], nextCursor: 'seq_1' }))
      .mockResolvedValueOnce(err(appError('forbidden', 'Denied')));
    await run('--json', 'audit', 'list', '--all');
    expect(soleJson()).toMatchObject({ code: 'forbidden' });
  });
  it('prints an empty audit log and rejects invalid page arguments before transport', async () => {
    await run('audit', 'list');
    expect(logSpy).toHaveBeenCalledWith('no audit events');
    h.api.listAudit.mockClear();
    await run('audit', 'list', '--limit', '201');
    expect(h.api.listAudit).not.toHaveBeenCalled();
  });
  it('lists audit events with the supplied cursor and limit', async () => {
    h.api.listAudit.mockResolvedValue(ok({ items: [{ seq: '42', action: 'task.create', entityId: 'tsk-test' }], nextCursor: null }));
    await run('audit', 'list', '--cursor', 'seq_15', '--limit', '2');
    expect(h.api.listAudit).toHaveBeenCalledWith({ cursor: 'seq_15', limit: 2 });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('42 task.create tsk-test');
  });
});

it('me and workspace show/update use the v1 client and validate CLI settings', async () => {
  const workspace = { id: 'wsp_test', name: 'Home', locale: 'pl' };
  h.api.currentMe.mockResolvedValue(ok({ email: 'me@example.test', workspace }));
  h.api.workspace.mockResolvedValue(ok(workspace));
  h.api.updateWorkspace.mockResolvedValue(ok(workspace));
  await run('--json', 'me');
  expect(soleJson()).toMatchObject({ ok: true, data: { workspace } });
  await run('me');
  logSpy.mockClear();
  await run('--json', 'workspace', 'show');
  expect(soleJson()).toMatchObject({ ok: true, data: workspace });
  await run('workspace', 'show');
  await run('--json', 'workspace', 'update', '--locale', 'pl', '--week-start', '7');
  expect(h.api.updateWorkspace).toHaveBeenCalledWith({ locale: 'pl', weekStart: 7 }, undefined, false);
  await run('workspace', 'update', '--name', 'Home');
  h.api.updateWorkspace.mockResolvedValue(ok({ dryRun: true }));
  await run('workspace', 'update', '--name', 'Home');
  logSpy.mockClear();
  await run('--json', 'workspace', 'update', '--locale', 'de');
  expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
});

const catalogListMethods = new Set(['projects', 'statuses', 'sections']);
const catalogId = 'prj_01kc000000e008000000000001';
const statusId = 'sts_01kc000000e008000000000001';
const sectionId = 'sec_01kc000000e008000000000001';
const catalogCommands = [
  ['projects', ['project', 'list']], ['projectGet', ['project', 'show', catalogId]],
  ['projectCreate', ['project', 'add', '--key', 'ONE', '--name', 'One']],
  ['projectUpdate', ['project', 'update', catalogId, '--name', 'Changed']],
  ['projectArchive', ['project', 'archive', catalogId]], ['projectUnarchive', ['project', 'unarchive', catalogId]], ['projectDelete', ['project', 'delete', catalogId]],
  ['statuses', ['status', 'list', '--project-id', catalogId]], ['statusGet', ['status', 'show', statusId]],
  ['statusCreate', ['status', 'add', '--project-id', catalogId, '--name', 'Review', '--category', 'started']],
  ['statusUpdate', ['status', 'update', statusId, '--name', 'Changed']], ['statusDelete', ['status', 'delete', statusId]],
  ['sections', ['section', 'list', '--project-id', catalogId]], ['sectionGet', ['section', 'show', sectionId]],
  ['sectionCreate', ['section', 'add', '--project-id', catalogId, '--name', 'Section']],
  ['sectionUpdate', ['section', 'update', sectionId, '--name', 'Changed']], ['sectionArchive', ['section', 'archive', sectionId]], ['sectionDelete', ['section', 'delete', sectionId]],
] as const;
describe('project catalog CLI', () => {
  it.each(catalogCommands)('%s emits one JSON envelope and invokes its typed client', async (method, args) => {
    await run('--json', ...args);
    expect(h.api[method]).toHaveBeenCalledTimes(1);
    expect(soleJson()).toEqual({ ok: true, data: catalogListMethods.has(method) ? { items: [catalogItem], nextCursor: null } : catalogItem });
    expect(process.exitCode).toBe(0);
  });
  it.each(catalogCommands)('%s prints a human-readable result', async (method, args) => {
    await run(...args); expect(h.api[method]).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledOnce();
    expect(String(logSpy.mock.calls[0]?.[0])).toContain('(catalog-item)');
  });
  it('passes archive filters, anchors and dryRun while rejecting invalid fields with exit 2', async () => {
    await run('project', 'list', '--include-archived');
    expect(h.api.projects).toHaveBeenCalledWith({ includeArchived: 'true' });
    await run('section', 'update', sectionId, '--before', sectionId, '--dry-run');
    expect(h.api.sectionUpdate).toHaveBeenCalledWith(sectionId, { position: { before: sectionId } }, true);
    await run('--json', 'project', 'add', '--key', 'bad', '--name', 'Bad');
    expect(process.exitCode).toBe(2); expect(h.api.projectCreate).not.toHaveBeenCalled();
  });
});

it('project CLI can clear its parent and icon explicitly', async () => {
  await run('project', 'update', catalogId, '--parent-id', 'none', '--icon', 'none');
  expect(h.api.projectUpdate).toHaveBeenCalledWith(catalogId, { parentId: null, icon: null }, undefined, false);
});

it.each([['project', 'projects'], ['status', 'statuses'], ['status-set', 'statuses'], ['section', 'sections']] as const)('%s list --all follows cursors and emits one JSON envelope', async (command, method) => {
  h.api[method].mockResolvedValueOnce(ok({ items: [{ id: 'first' }], nextCursor: 'next' })).mockResolvedValueOnce(ok({ items: [{ id: 'second' }], nextCursor: null }));
  await run('--json', command, 'list', '--all', '--include-archived', '--limit', '1', ...(command === 'project' ? [] : ['--project-id', catalogId]));
  expect(h.api[method]).toHaveBeenCalledTimes(2);
  expect(h.api[method]).toHaveBeenNthCalledWith(2, { includeArchived: 'true', limit: 1, cursor: 'next', ...(command === 'project' ? {} : { projectId: catalogId }) });
  expect(soleJson()).toEqual({ ok: true, data: { items: [{ id: 'first' }, { id: 'second' }], nextCursor: null } });
});

it.each([['--archived', true], ['--no-archived', false], [null, undefined]] as const)('status update preserves explicit archived flag %s', async (flag, archived) => {
  await run('--json', 'status', 'update', statusId, '--name', 'Changed', ...(flag ? [flag] : []));
  expect(h.api.statusUpdate).toHaveBeenCalledWith(statusId, { name: 'Changed', ...(archived === undefined ? {} : { archived }) }, false);
});

it('status add rejects archived flags without issuing a request', async () => {
  await run('--json', 'status', 'add', '--project-id', catalogId, '--name', 'Review', '--category', 'started', '--archived');
  expect(process.exitCode).toBe(2);
  expect(soleJson()).toMatchObject({ code: 'validation', status: 400 });
  expect(h.api.statusCreate).not.toHaveBeenCalled();
});

describe('task fields and label commands', () => {
  const projectId = 'prj_01hw938nkre008000000000003';
  const statusId = 'sts_01hw938nkre008000000000004';
  const sectionId = 'sec_01hw938nkre008000000000005';
  const labelId = 'lbl_01hw938nkre008000000000006';
  it('resolves project keys and forwards every create flag including repeatable labels and external refs', async () => {
    h.api.projects.mockResolvedValue(ok({ items: [{ id: projectId, key: 'WORK' }], nextCursor: null }));
    await run('task', 'add', 'Fields', '--project', 'work', '--status', statusId, '--section', sectionId, '--priority', '1', '--due', '2026-03-29', '--label', labelId, '--external', 'source:one', '--external', 'source:two', '--json');
    expect(h.api.createTask).toHaveBeenCalledWith(taskCreateInputSchema.parse({ title: 'Fields', projectId, statusId, sectionId, priority: 1, due: { kind: 'date', date: '2026-03-29' }, labelIds: [labelId], externalRefs: [{ source: 'source', id: 'one' }, { source: 'source', id: 'two' }] }), false);
    expect(process.exitCode).toBe(0);
  });
  it('prints a continuation that preserves all validated filters and page size', async () => {
    h.api.listTasks.mockResolvedValueOnce(ok({ items: [], nextCursor: 'next' })).mockResolvedValueOnce(ok({ items: [], nextCursor: null }));
    await run('task', 'list', '--project', projectId, '--status', statusId, '--label', labelId, '--limit', '2');
    const line = String(logSpy.mock.calls[0]?.[0]).split('\n').find((line) => line.startsWith('more: '));
    expect(line).toBe(`more: taskoid task list --project ${projectId} --status ${statusId} --label ${labelId} --limit 2 --cursor next`);
    await run(...(line ?? '').replace('more: taskoid ', '').split(' '));
    expect(h.api.listTasks).toHaveBeenLastCalledWith({ projectId, statusId, labelId, limit: 2, cursor: 'next' });
  });
  it('resolves archived projects on every lookup page only for listing', async () => {
    h.api.projects.mockResolvedValueOnce(ok({ items: [], nextCursor: 'next' })).mockResolvedValueOnce(ok({ items: [{ id: projectId, key: 'WORK', archivedAt: '2026-11-24T00:00:00Z' }], nextCursor: null }));
    await run('task', 'list', '--project', 'work', '--json');
    expect(h.api.projects).toHaveBeenNthCalledWith(1, { includeArchived: 'true' });
    expect(h.api.projects).toHaveBeenNthCalledWith(2, { includeArchived: 'true', cursor: 'next' });
    expect(h.api.listTasks).toHaveBeenLastCalledWith({ projectId });
    await run('task', 'list', '--project', projectId, '--json');
    expect(h.api.listTasks).toHaveBeenLastCalledWith({ projectId });
    h.api.projects.mockResolvedValue(ok({ items: [], nextCursor: null }));
    await run('task', 'add', 'Forbidden', '--project', 'work', '--json');
    expect(h.api.projects).toHaveBeenLastCalledWith({});
    expect(h.api.createTask).not.toHaveBeenCalled();
  });
  it('preserves task filters across --all pages', async () => {
    h.api.listTasks.mockResolvedValueOnce(ok({ items: [], nextCursor: 'next' })).mockResolvedValueOnce(ok({ items: [], nextCursor: null }));
    await run('task', 'list', '--project', projectId, '--status', statusId, '--label', labelId, '--all', '--json');
    expect(h.api.listTasks).toHaveBeenLastCalledWith({ projectId, statusId, labelId, cursor: 'next' });
  });
  it('rejects missing project keys, API lookup errors and malformed flags without a task write', async () => {
    h.api.projects.mockResolvedValue(ok({ items: [], nextCursor: null }));
    await run('task', 'add', 'Missing', '--project', 'ABSENT', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.createTask).not.toHaveBeenCalled();
    h.api.projects.mockResolvedValue(err(appError('forbidden', 'Denied')));
    await run('task', 'list', '--project', 'WORK', '--json');
    expect(process.exitCode).toBe(4);
    await run('task', 'add', 'Bad', '--external', 'missing-colon', '--json');
    expect(process.exitCode).toBe(2);
  });
  it('shows task labels and relation ids from the single-read response and handles read failures', async () => {
    const relationId = 'rel_' + '1'.repeat(26);
    h.api.getTask.mockResolvedValue(ok({ task: { ref: 'INB-1', title: 'Task', description: 'Description', due: null }, labels: [{ name: 'Renamed' }], relations: [{ id: relationId, kind: 'blocked_by', direction: 'incoming', task: { ref: 'INB-2', title: 'Blocker' } }] }));
    await run('task', 'show', 'inb-1');
    expect(logSpy).toHaveBeenCalledWith('INB-1 Task\nDescription\nlabels: Renamed\ndue: null\nblocked_by (incoming): INB-2 Blocker (' + relationId + ')');
    h.api.getTask.mockResolvedValue(err(appError('not_found', 'Missing')));
    await run('task', 'show', 'INB-9', '--json');
    expect(process.exitCode).toBe(5);
  });
  it('lists adds renames and deletes labels with preview forwarding', async () => {
    h.api.listLabels.mockResolvedValue(ok({ items: [{ id: labelId, name: 'Label' }], nextCursor: null }));
    await run('label', 'list');
    expect(logSpy).toHaveBeenCalledWith(`Label\t(${labelId})`);
    await run('label', 'add', 'Label', '--color', 'red', '--dry-run', '--json');
    expect(h.api.addLabel).toHaveBeenCalledWith({ name: 'Label', color: 'red' }, true);
    await run('label', 'rename', labelId, 'Renamed', '--json');
    expect(h.api.updateLabel).toHaveBeenCalledWith(labelId, { name: 'Renamed' }, false);
    await run('label', 'delete', labelId, '--dry-run', '--json');
    expect(h.api.deleteLabel).toHaveBeenCalledWith(labelId, true);
  });
});

describe('overview and portfolio commands', () => {
  const projectId = 'prj_01hw938nkre008000000000010';
  const epicId = 'epc_01hw938nkre008000000000010';
  const progress = { total: 2, started: 0, completed: 1, cancelled: 0, percent: 50 };
  const bar = { span: { start: '2026-11-01', end: '2026-12-05', startSource: 'startOn', endSource: 'targetOn' }, blocked: true, percent: 50, progress, ticks: [{ workLogId: 'wl_01hw938nkre008000000000010' }] };
  const epicBar = { ...bar, id: epicId, ref: 'E-1', name: 'Launch', color: 'gray', state: 'active', targetOn: '2026-12-05', otherProjectIds: [] };
  const portfolio = {
    today: '2026-12-07', timezone: 'Europe/Warsaw',
    projects: [
      { id: projectId, key: 'INB', name: 'Inbox', color: 'gray', lastActivityAt: '2026-12-07T10:00:00Z', epics: [epicBar], unplanned: null },
      { id: projectId, key: 'OPS', name: 'Ops', color: 'gray', lastActivityAt: '2026-12-06T10:00:00Z', epics: [],
        unplanned: { ...bar, span: { ...bar.span, start: '2026-12-07', end: '2026-12-07', startSource: 'today', endSource: 'projected' }, blocked: false, percent: null, ticks: [] } },
    ],
    unassignedEpics: [{ ...epicBar, ref: 'E-2', name: 'Loose', blocked: false, ticks: [] }],
  };

  afterEach(() => { vi.useRealTimers(); });

  it('prints the overview as one JSON envelope or as human lines', async () => {
    h.api.overview.mockResolvedValue(ok({
      projects: [{ id: projectId, key: 'INB', name: 'Inbox', color: 'gray', openCount: 3, startedCount: 1, nextDueOn: '2026-12-09', lastActivityAt: '2026-12-07T10:00:00Z' }],
      epics: [{ id: epicId, ref: 'E-1', name: 'Launch', state: 'active', progress }],
      blocked: [{ id: 'tsk_1', ref: 'INB-2', title: 'Wait', projectId, blocked: true, openBlockerCount: 1 }],
      needsDecision: [{ id: 'tsk_2', ref: 'INB-3', title: 'Pick', projectId, reasons: ['agentQuestion'] }],
      activeWorkLogs: [{ id: 'wl_1', agentKind: 'codex', projectId, taskIds: [], host: 'dev-host', lastActivityAt: '2026-12-07T10:00:00Z' }],
      unroutedWorkLogs: [
        { id: 'wl_2', agentKind: 'claude-code', host: 'mac', repoRoot: '/repo', cwd: '/repo/sub' },
        { id: 'wl_3', agentKind: 'codex', host: 'mac', repoRoot: null, cwd: '/tmp/work' },
        { id: 'wl_4', agentKind: 'codex', host: 'mac', repoRoot: null, cwd: null },
      ],
    }));
    await run('--json', 'overview');
    expect(soleJson()).toMatchObject({ ok: true, data: { projects: [{ key: 'INB' }] } });
    expect(h.api.overview).toHaveBeenCalledWith({});
    logSpy.mockClear();
    await run('overview');
    expect(logSpy).toHaveBeenLastCalledWith([
      'INB\tInbox\topen 3\tstarted 1\tdue 2026-12-09', 'E-1\tLaunch\t[active]\t50%', 'blocked\tINB-2\tWait', 'decide\tINB-3\tPick\tagentQuestion', 'active\twl_1\tcodex\tdev-host',
      'unrouted\twl_2\tclaude-code\tmac\t/repo', 'unrouted\twl_3\tcodex\tmac\t/tmp/work', 'unrouted\twl_4\tcodex\tmac\t-',
      'route: taskoid worklog route <id> <KEY|prj_>',
    ].join('\n'));
    h.api.overview.mockResolvedValue(ok({ projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [] }));
    await run('overview');
    expect(logSpy).toHaveBeenLastCalledWith('no projects');
  });

  it('narrows overview by --project key or prj_ id', async () => {
    h.api.projects.mockResolvedValue(ok({ items: [{ id: projectId, key: 'INB', name: 'Inbox' }], nextCursor: null }));
    h.api.overview.mockResolvedValue(ok({
      projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
      readable: { tasks: true, comments: true, epics: true, workLogs: true },
    }));
    await run('--json', 'overview', '--project', 'inb');
    expect(h.api.overview).toHaveBeenLastCalledWith({ projectId });
    await run('--json', 'overview', '--project', projectId);
    expect(h.api.overview).toHaveBeenLastCalledWith({ projectId });
    logSpy.mockClear();
    await run('--json', 'overview', '--project', 'prj_invalid');
    expect(process.exitCode).toBe(2);
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
  });

  it('prints a framed project brief from --project or .taskoid.json and exits 8 when unreachable', async () => {
    h.api.projects.mockResolvedValue(ok({ items: [{ id: projectId, key: 'INB', name: 'Inbox' }], nextCursor: null }));
    h.api.overview.mockResolvedValue(ok({
      projects: [{ id: projectId, key: 'INB', name: 'Inbox', color: 'gray', openCount: 1, startedCount: 1, nextDueOn: null, lastActivityAt: '2026-12-07T10:00:00Z' }],
      epics: [{ id: epicId, ref: 'E-1', name: 'Launch', state: 'active', progress }],
      blocked: [],
      needsDecision: [{ id: 'tsk_2', ref: 'INB-1', title: 'Pick TTL', projectId, reasons: ['agentQuestion'] }],
      activeWorkLogs: [],
      unroutedWorkLogs: [],
      readable: { tasks: true, comments: true, epics: true, workLogs: true },
    }));
    h.api.listTasks.mockResolvedValue(ok({
      items: [{ id: 'tsk_2', ref: 'INB-1', title: 'Pick TTL', statusCategory: 'started', priority: 1, blocked: false, due: null, deadline: null, rank: 'a1' }],
      nextCursor: null,
    }));

    await run('--json', 'brief', '--project', 'INB');
    expect(h.api.overview).toHaveBeenLastCalledWith({ projectId }, expect.any(AbortSignal));
    expect(h.api.listTasks).toHaveBeenLastCalledWith({ projectId, open: 'true', limit: 200 }, expect.any(AbortSignal));
    expect(soleJson()).toMatchObject({ ok: true, data: { projectId, activeEpics: [{ ref: 'E-1', untrustedName: 'Launch' }], openTasks: [{ ref: 'INB-1' }] } });

    logSpy.mockClear();
    await run('brief', '--project', projectId);
    const rendered = String(logSpy.mock.calls.at(-1)?.[0] ?? '');
    expect(rendered).toContain('BEGIN TASKOID DATA');
    expect(rendered).toContain('--- END TASKOID DATA ---');
    expect(rendered).toContain('E-1 [50%, 1/2] "Launch"');
    expect(Buffer.byteLength(`${rendered}\n`, 'utf8')).toBeLessThanOrEqual(4096);

    h.api.overview.mockResolvedValueOnce(err({
      type: 'https://github.com/coderoadpl/taskoid/blob/main/docs/errors.md#internal',
      title: 'internal', status: 500, detail: 'Network error calling /api/v1/overview: fetch failed',
      instance: '/api/v1/overview', ok: false, code: 'internal', requestId: 'local-1', retryable: false,
      details: { transport: 'network' }, message: 'Network error calling /api/v1/overview: fetch failed',
    }));
    logSpy.mockClear();
    await run('--json', 'brief', '--project', projectId);
    expect(process.exitCode).toBe(8);
    expect(soleJson()).toMatchObject({ ok: false, code: 'unavailable' });

    const oldServerOverview = {
      projects: [{ id: projectId, key: 'INB', name: 'Inbox', color: 'gray', openCount: 1, startedCount: 1, nextDueOn: null, lastActivityAt: '2026-12-07T10:00:00Z' }],
      epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
    };
    h.api.overview.mockResolvedValueOnce(ok(oldServerOverview));
    logSpy.mockClear();
    await run('--json', 'overview', '--project', projectId);
    expect(process.exitCode).toBe(8);
    expect(soleJson()).toMatchObject({ ok: false, code: 'unavailable' });

    const repoDir = mkdtempSync(join(tmpdir(), 'taskoid-brief-ws-'));
    try {
      writeFileSync(join(repoDir, '.taskoid.json'), JSON.stringify({
        version: 1, workspaceId: 'acme', mode: 'project', projectId,
      }));
      h.config = singleProfile(h.config.currentOrigin, 'tok', null);
      h.clientOptions.length = 0;
      h.api.overview.mockResolvedValueOnce(ok({
        projects: [{ id: projectId, key: 'INB', name: 'Inbox', color: 'gray', openCount: 0, startedCount: 0, nextDueOn: null, lastActivityAt: '2026-12-07T10:00:00Z' }],
        epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
        readable: { tasks: true, comments: true, epics: true, workLogs: true },
      }));
      h.api.listTasks.mockResolvedValueOnce(ok({ items: [], nextCursor: null }));
      logSpy.mockClear();
      await run('--json', 'brief', '--cwd', repoDir);
      expect(soleJson()).toMatchObject({ ok: true, data: { projectId } });
      expect(h.clientOptions.at(-1)?.headers?.()['x-tenant']).toBe('acme');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('defaults the portfolio window to 30 days back and 90 days ahead of the local date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 7, 12));
    h.api.portfolio.mockResolvedValue(ok(portfolio));
    await run('--json', 'portfolio');
    expect(h.api.portfolio).toHaveBeenCalledWith({ from: '2026-11-07', to: '2027-03-07' });
    expect(soleJson()).toMatchObject({ ok: true, data: { today: '2026-12-07' } });
  });

  it('passes an explicit window and closed epics, and prints bars per project', async () => {
    h.api.portfolio.mockResolvedValue(ok(portfolio));
    await run('portfolio', '--from', '2026-11-01', '--to', '2026-12-31', '--include-closed');
    expect(h.api.portfolio).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-12-31', includeClosed: 'true' });
    expect(logSpy).toHaveBeenLastCalledWith([
      'today 2026-12-07 (Europe/Warsaw)',
      'INB\tInbox', '  E-1\tLaunch\t2026-11-01..2026-12-05\t50%\tblocked\t1 tick(s)',
      'OPS\tOps', '  unplanned\t2026-12-07..2026-12-07\t-',
      'no home project', '  E-2\tLoose\t2026-11-01..2026-12-05\t50%',
    ].join('\n'));
  });

  it('rejects a reversed or malformed window before calling the API', async () => {
    await run('--json', 'portfolio', '--from', '2026-12-05', '--to', '2026-12-01');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
    logSpy.mockClear();
    await run('--json', 'portfolio', '--from', 'yesterday');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(h.api.portfolio).not.toHaveBeenCalled();
  });
});

describe('agent-feed command', () => {
  const projectId = 'prj_01hw938nkre008000000000012';
  const workLogItem = {
    kind: 'worklog', id: 'wl_01hw938nkre008000000000010', occurredAt: '2026-12-07T11:00:00.000Z', agentKind: 'codex', state: 'active',
    displayState: 'stalled', host: 'mac', projectId: null, title: null, summary: null, taskIds: [], open: { kind: 'copy', text: 's-1', label: 'Session' },
  };
  const auditItem = {
    kind: 'audit', id: 'aud_01hw938nkre008000000000011', seq: '4', occurredAt: '2026-12-07T10:00:00.000Z', action: 'task.update', entityType: 'task',
    entityId: 'tsk_01hw938nkre008000000000013', projectId, actorId: 'act_01hw938nkre008000000000014', agentKind: 'claude-code', host: null,
    source: 'hook', changes: [],
  };
  beforeEach(() => {
    h.api.projects.mockResolvedValue(ok({ items: [{ ...catalogItem, id: projectId }], nextCursor: null }));
  });

  it('passes resolved filters and prints work log and audit lines with the next page command', async () => {
    h.api.agentFeed.mockResolvedValue(ok({ items: [workLogItem, auditItem], nextCursor: 'next' }));
    await run('agent-feed', '--agent-kind', 'codex', '--host', 'mac', '--project', 'one', '--kind', 'worklog', '--unrouted', '--limit', '2');
    expect(h.api.agentFeed).toHaveBeenLastCalledWith({ agentKind: 'codex', host: 'mac', projectId, kind: 'worklog', unrouted: 'true', limit: 2 });
    expect(logSpy).toHaveBeenLastCalledWith([
      `2026-12-07T11:00:00.000Z\tworklog\t${workLogItem.id}\t[stalled]\tcodex\tmac\t-\tunrouted`,
      `2026-12-07T10:00:00.000Z\ttask.update\t${auditItem.entityId}\tclaude-code\t-\t${projectId}`,
      `more: taskoid agent-feed --agent-kind codex --host mac --project ${projectId} --kind worklog --unrouted --limit 2 --cursor next`,
    ].join('\n'));
    logSpy.mockClear();
    await run('--json', 'agent-feed', '--action', 'task.update', '--cursor', 'next');
    expect(h.api.agentFeed).toHaveBeenLastCalledWith({ action: 'task.update', cursor: 'next' });
    expect(soleJson()).toMatchObject({ ok: true, data: { nextCursor: 'next' } });
  });

  it('asks for routed items with --routed and shell-quotes filter values in the next page command', async () => {
    h.api.agentFeed.mockResolvedValue(ok({ items: [auditItem], nextCursor: 'next' }));
    await run('agent-feed', '--routed', '--host', "Al's mac", '--action', 'task.update');
    expect(h.api.agentFeed).toHaveBeenLastCalledWith({ host: "Al's mac", action: 'task.update', unrouted: 'false' });
    expect(logSpy).toHaveBeenLastCalledWith([
      `2026-12-07T10:00:00.000Z\ttask.update\t${auditItem.entityId}\tclaude-code\t-\t${projectId}`,
      `more: taskoid agent-feed --host 'Al'\\''s mac' --action task.update --routed --cursor next`,
    ].join('\n'));
    await run('agent-feed', '--host', 'my mac');
    expect(h.api.agentFeed).toHaveBeenLastCalledWith({ host: 'my mac' });
    expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining("more: taskoid agent-feed --host 'my mac' --cursor next"));
  });

  it('keeps the invocation origin and workspace in the next page command', async () => {
    h.api.agentFeed.mockResolvedValue(ok({ items: [auditItem], nextCursor: 'next' }));
    await run('--origin', 'https://taskoid.test', '--workspace', 'acme', 'agent-feed', '--kind', 'audit');
    expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining('more: taskoid --origin https://taskoid.test --workspace acme agent-feed --kind audit --cursor next'));
    await run('--api-url', 'https://alias.test', '--tenant', 'globex', 'agent-feed');
    expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining('more: taskoid --origin https://alias.test --workspace globex agent-feed --cursor next'));
  });

  it('keeps an origin and workspace set through the environment in the next page command', async () => {
    h.api.agentFeed.mockResolvedValue(ok({ items: [auditItem], nextCursor: 'next' }));
    vi.stubEnv('TASKOID_API_URL', 'https://env.test');
    vi.stubEnv('TASKOID_WORKSPACE', 'initech');
    try {
      await run('agent-feed', '--project', 'one');
      expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining(`more: taskoid --origin https://env.test --workspace initech agent-feed --project ${projectId} --cursor next`));
      await run('--workspace', 'acme', 'agent-feed');
      expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining('more: taskoid --origin https://env.test --workspace acme agent-feed --cursor next'));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('rejects --routed together with --unrouted as a validation error', async () => {
    await run('--json', 'agent-feed', '--routed', '--unrouted');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', details: { formErrors: ['--routed and --unrouted cannot be combined'] } });
    expect(process.exitCode).toBe(2);
    expect(h.api.agentFeed).not.toHaveBeenCalled();
    expect(h.api.projects).not.toHaveBeenCalled();
  });

  it('rejects invalid filters and unknown project keys before calling the API', async () => {
    await run('--json', 'agent-feed', '--kind', 'comment');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
    logSpy.mockClear();
    await run('--json', 'agent-feed', '--project', 'nope');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(h.api.agentFeed).not.toHaveBeenCalled();
  });
});

describe('epic commands', () => {
  const epicId = 'epc_01hw938nkre008000000000010';
  const epic = { id: epicId, ref: 'E-1', name: 'Launch', state: 'active', description: 'Scope', progress: { total: 2, completed: 1, cancelled: 0, percent: 50 } };
  const written = ok({ epic, tasks: [{ ref: 'INB-1' }] });
  it('lists, shows and writes epics with human lines, If-Match and close options', async () => {
    h.api.listEpics.mockReset().mockResolvedValueOnce(ok({ items: [epic], nextCursor: 'next' }));
    await run('epic', 'list', '--state', 'active', '--limit', '1');
    expect(String(logSpy.mock.calls.at(-1)?.[0])).toContain(`E-1\tLaunch\t[active]\t1/2 (50%)\t(${epicId})`);
    h.api.listEpics.mockResolvedValueOnce(ok({ items: [epic], nextCursor: 'next' })).mockResolvedValueOnce(ok({ items: [epic], nextCursor: null }));
    await run('epic', 'list', '--all', '--json');
    expect(h.api.listEpics).toHaveBeenLastCalledWith({ cursor: 'next' });
    h.api.getEpic.mockReset().mockResolvedValue(ok(epic));
    await run('epic', 'show', 'E-1');
    expect(logSpy).toHaveBeenLastCalledWith(`E-1\tLaunch\t[active]\t1/2 (50%)\t(${epicId})\nScope`);
    for (const fn of [h.api.createEpic, h.api.updateEpic, h.api.startEpic, h.api.reopenEpic, h.api.deleteEpic, h.api.restoreEpic, h.api.completeEpic, h.api.cancelEpic]) fn.mockReset().mockResolvedValue(written);
    await run('epic', 'add', 'Launch', 'beta', '--target-on', '2026-12-12', '--owner', 'null');
    expect(h.api.createEpic).toHaveBeenLastCalledWith({ name: 'Launch beta', description: '', ownerActorId: null, startOn: null, targetOn: '2026-12-12', color: 'gray' }, false);
    expect(logSpy).toHaveBeenLastCalledWith(`created: E-1\tLaunch\t[active]\t1/2 (50%)\t(${epicId})\n  task INB-1`);
    await run('epic', 'edit', 'E-1', '--name', 'Renamed', '--after', epicId, '--if-match', '"2"', '--json');
    expect(h.api.updateEpic).toHaveBeenLastCalledWith('E-1', { name: 'Renamed', position: { after: epicId } }, '"2"', false);
    await run('epic', 'start', 'E-1', '--json');
    expect(h.api.startEpic).toHaveBeenLastCalledWith('E-1', undefined, false);
    await run('epic', 'close', 'E-1', '--open-tasks', 'detach', '--dry-run', '--json');
    expect(h.api.completeEpic).toHaveBeenLastCalledWith('E-1', { openTasks: 'detach' }, undefined, true);
    await run('epic', 'cancel', 'E-1', '--json');
    expect(h.api.cancelEpic).toHaveBeenLastCalledWith('E-1', {}, undefined, false);
    await run('epic', 'delete', 'E-1', '--if-match', 'bad', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.deleteEpic).not.toHaveBeenCalled();
    await run('epic', 'complete', 'E-1', '--if-match', 'bad', '--json');
    expect(process.exitCode).toBe(2);
    await run('epic', 'complete', 'E-1', '--open-tasks', 'drop', '--json');
    expect(process.exitCode).toBe(2);
    await run('epic', 'list', '--state', 'gone', '--json');
    expect(process.exitCode).toBe(2);
  });
  it('sends null only for the nullable epic fields and the literal text for the others', async () => {
    h.api.createEpic.mockReset().mockResolvedValue(written);
    h.api.updateEpic.mockReset().mockResolvedValue(written);
    process.exitCode = undefined;
    await run('epic', 'create', 'null', '--description', 'null', '--color', 'gray', '--json');
    expect(process.exitCode).toBeUndefined();
    expect(h.api.createEpic).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'null', description: 'null' }), false);
    await run('epic', 'update', 'E-1', '--description', 'null', '--owner', 'null', '--start-on', 'null', '--target-on', 'null', '--json');
    expect(process.exitCode).toBeUndefined();
    expect(h.api.updateEpic).toHaveBeenLastCalledWith('E-1', { description: 'null', ownerActorId: null, startOn: null, targetOn: null }, undefined, false);
  });
  it('rejects task list --epic null instead of listing every task', async () => {
    h.api.listTasks.mockReset().mockResolvedValue(ok({ items: [], nextCursor: null }));
    await run('task', 'list', '--epic', 'null', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.listTasks).not.toHaveBeenCalled();
  });
  it('rejects worklog list --epic null instead of listing every work log', async () => {
    h.api.getEpic.mockReset();
    h.api.listWorkLogs.mockReset().mockResolvedValue(ok({ items: [], nextCursor: null }));
    await run('worklog', 'list', '--epic', 'null', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.getEpic).not.toHaveBeenCalled();
    expect(h.api.listWorkLogs).not.toHaveBeenCalled();
  });
  it('resolves E-n refs on task flags and clears with null', async () => {
    h.api.getEpic.mockReset().mockResolvedValue(ok(epic));
    h.api.createTask.mockResolvedValue(ok({ task: { ref: 'INB-1', title: 'T', id: 'tsk' } }));
    await run('task', 'add', 'Linked', '--epic', 'E-1', '--json');
    expect(h.api.createTask).toHaveBeenLastCalledWith(taskCreateInputSchema.parse({ title: 'Linked', epicId }), false);
    h.api.listTasks.mockResolvedValue(ok({ items: [], nextCursor: null }));
    await run('task', 'list', '--epic', 'e-1', '--json');
    expect(h.api.listTasks).toHaveBeenLastCalledWith({ epicId });
    h.api.updateTask.mockReset().mockResolvedValue(ok({ task: { ref: 'INB-1' } }));
    await run('task', 'edit', 'INB-1', '--epic', 'null', '--json');
    expect(h.api.updateTask).toHaveBeenLastCalledWith('INB-1', { epicId: null }, undefined, undefined, false);
    await run('task', 'update', 'INB-1', '--epic', epicId, '--json');
    expect(h.api.updateTask).toHaveBeenLastCalledWith('INB-1', { epicId }, undefined, undefined, false);
    h.api.getEpic.mockResolvedValue(err(appError('not_found', 'Epic not found')));
    for (const argv of [['task', 'add', 'Lost', '--epic', 'E-9'], ['task', 'list', '--epic', 'E-9'], ['task', 'update', 'INB-1', '--epic', 'E-9']]) {
      await run(...argv, '--json');
      expect(process.exitCode).toBe(5);
    }
  });
});

describe('task bulk command', () => {
  it('honours the mode in a {mode, ops} file unless --partial overrides it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'taskoid-bulk-'));
    const ops = [{ clientItemId: 'a', op: 'create', input: { title: 'A' } }];
    const file = join(dir, 'ops.json');
    writeFileSync(file, JSON.stringify({ mode: 'partial', ops }));
    await run('task', 'bulk', '--file', file, '--json');
    expect(h.api.bulkTasks).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'partial' }), false);
    writeFileSync(file, JSON.stringify(ops));
    await run('task', 'bulk', '--file', file, '--json');
    expect(h.api.bulkTasks).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'atomic' }), false);
    await run('task', 'bulk', '--file', file, '--partial', '--dry-run', '--json');
    expect(h.api.bulkTasks).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'partial' }), true);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('task update and transition commands', () => {
  it('forwards all mutation flags and quoted conditional versions', async () => {
    h.api.updateTask.mockResolvedValue(ok({ task: { ref: 'INB-1' } }));
    const id = 'tsk_01hw938nkre008000000000001'; const labelId = 'lbl_01hw938nkre008000000000006';
    await run('task', 'update', 'INB-1', '--title', 'Changed', '--priority', '2', '--label-add', labelId, '--label-remove', labelId, '--before', id, '--if-match', '"1"', '--json');
    expect(h.api.updateTask).toHaveBeenCalledWith('INB-1', expect.objectContaining({ title: 'Changed', priority: 2, labelIds: { add: [labelId], remove: [labelId] }, position: { before: id } }), '"1"', undefined, false);
    await run('task', 'move', 'INB-1', '--section', 'null', '--after', id);
    expect(logSpy).toHaveBeenCalledWith('updated: INB-1');
    await run('task', 'update', 'INB-1', '--label', labelId);
    expect(h.api.updateTask).toHaveBeenLastCalledWith('INB-1', expect.objectContaining({ labelIds: [labelId] }), undefined, undefined, false);
  });
  it.each([['complete', 'completeTask'], ['cancel', 'cancelTask'], ['reopen', 'reopenTask']] as const)('forwards %s intents and exits 6 on conflict', async (verb, method) => {
    h.api[method].mockResolvedValue(ok({ task: { ref: 'INB-1' } }));
    await run('task', verb, 'INB-1', '--cascade', 'complete', '--if-match', '"2"');
    expect(h.api[method]).toHaveBeenCalledWith('INB-1', { cascade: 'complete' }, '"2"', undefined, false);
    expect(logSpy).toHaveBeenCalledWith(verb + ': INB-1');
    h.api[method].mockResolvedValue(err(appError('conflict', 'Open children', { reason: 'open_subtasks' })));
    await run('task', verb, 'INB-1', '--json'); expect(process.exitCode).toBe(6);
    await run('task', verb, 'INB-1', '--if-match', '*', '--json'); expect(process.exitCode).toBe(2);
    await run('task', verb, 'INB-1', '--cascade', 'bad', '--json'); expect(process.exitCode).toBe(2);
  });
  it('rejects malformed updates and reports preconditions as conflict exit 6', async () => {
    await run('task', 'update', 'INB-1', '--due', '{bad', '--json'); expect(process.exitCode).toBe(2); expect(h.api.updateTask).not.toHaveBeenCalled();
    h.api.projects.mockResolvedValue(ok({ items: [], nextCursor: null }));
    await run('task', 'move', 'INB-1', '--project', 'NOPE', '--json'); expect(process.exitCode).toBe(2);
    h.api.updateTask.mockResolvedValue(err(appError('precondition_failed', 'Stale', { current: { version: 2 } })));
    await run('task', 'update', 'INB-1', '--title', 'Stale', '--if-match', '"1"', '--json'); expect(process.exitCode).toBe(6);
  });
});

it('prints one JSON document when both cascade and If-Match are invalid', async () => {
  await run('task', 'complete', 'INB-1', '--cascade', 'invalid', '--if-match', '*', '--json');
  expect(process.exitCode).toBe(2); expect(h.api.completeTask).not.toHaveBeenCalled();
  expect(JSON.parse(logSpy.mock.calls.map((args) => args[0]).join('\n'))).toMatchObject({ ok: false });
});
it.each(['update', 'move'])('rejects task %s without flags before HTTP', async (verb) => {
  await run('task', verb, 'INB-1', '--json'); expect(process.exitCode).toBe(2); expect(h.api.updateTask).not.toHaveBeenCalled();
});
it('prints the parsed dates, warnings and blockers of a human quick-add preview', async () => {
  const due = { kind: 'instant', at: '2026-11-26T16:30:00.000Z', tz: 'Europe/Warsaw' };
  h.api.quickAddTask.mockResolvedValue(ok({ mode: 'preview', preview: {
    task: { title: 'Call za 9999 lat', projectId: null, sectionId: null, labelIds: [], priority: 4, due, deadline: null, start: { kind: 'date', date: '2026-11-30' }, durationMinutes: null, assigneeActorId: null },
    tokens: [{ kind: 'date', start: 5, end: 21, text: 'tomorrow 5:30 pm', field: 'due', value: due }], resolutions: [],
    warnings: [{ code: 'date_not_recognized', start: 22, end: 34, text: 'za 9999 lat' }], blockers: [{ code: 'unknown_name', start: 35, end: 42, text: '#Garaż' }],
  } }));
  await run('task', 'add', '--quick', 'Call tomorrow 5:30 pm za 9999 lat #Garaż', '--preview');
  expect(logSpy.mock.calls.map((args) => args[0]).join('\n')).toBe([
    'title: Call za 9999 lat', '  [date] tomorrow 5:30 pm = due 2026-11-26T16:30:00.000Z Europe/Warsaw', '  start: 2026-11-30',
    '  ~ date_not_recognized: za 9999 lat', '  ! unknown_name: #Garaż',
  ].join('\n'));
});

it.each(['update', 'move', 'complete', 'cancel', 'reopen'])('forwards task %s previews', async (verb) => {
  const method = verb === 'complete' ? 'completeTask' : verb === 'cancel' ? 'cancelTask' : verb === 'reopen' ? 'reopenTask' : 'updateTask';
  h.api[method].mockResolvedValue(ok({ dryRun: true, result: { task: { ref: 'INB-1' } }, changes: [], warnings: [] }));
  await run('task', verb, 'INB-1', ...(verb === 'update' || verb === 'move' ? ['--title', 'Preview'] : []), '--dry-run', '--if-match', '"1"', '--json');
  expect(h.api[method]).toHaveBeenCalledWith('INB-1', expect.any(Object), '"1"', undefined, true);
  expect(JSON.parse(logSpy.mock.calls.map((args) => args[0]).join('\n'))).toMatchObject({ ok: true });
});

describe('PRD §24.6 global flags', () => {
  it('--origin and --workspace select the origin profile and workspace header, beating their aliases', async () => {
    h.config = {
      version: 2,
      currentOrigin: 'http://localhost:46317',
      profiles: { 'https://origin.test': { token: 'origin-token', tenant: null } },
    };
    await run('--origin', 'https://origin.test', '--api-url', 'https://alias.test', '--workspace', 'acme', '--tenant', 'globex', 'health');
    expect(h.apiOptions?.baseUrl).toBe('https://origin.test');
    expect(h.apiOptions?.headers?.()).toMatchObject({ authorization: 'Bearer origin-token', 'x-tenant': 'acme' });
  });

  it('TASKOID_ORIGIN and TASKOID_WORKSPACE win over the older env names', async () => {
    process.env['TASKOID_ORIGIN'] = 'https://origin-env.test';
    process.env['TASKOID_API_URL'] = 'https://api-url-env.test';
    process.env['TASKOID_WORKSPACE'] = 'acme';
    process.env['TASKOID_TENANT'] = 'globex';
    try {
      await run('health');
      expect(h.apiOptions?.baseUrl).toBe('https://origin-env.test');
      expect(h.apiOptions?.headers?.()).toMatchObject({ 'x-tenant': 'acme' });
    } finally {
      delete process.env['TASKOID_ORIGIN'];
      delete process.env['TASKOID_WORKSPACE'];
    }
  });

  it('validates only the winning value, so an invalid overridden flag or env never fails the command', async () => {
    process.env['TASKOID_API_URL'] = '';
    process.env['TASKOID_TENANT'] = 'Not A Slug';
    process.env['TASKOID_ORIGIN'] = 'not a url';
    process.env['TASKOID_WORKSPACE'] = 'Also Bad';
    const client = () => h.apiOptions;
    try {
      await run('--origin', 'https://origin.test', '--api-url', 'nope', '--workspace', 'acme', '--tenant', 'Bad Slug', 'health');
      expect(h.api.health).toHaveBeenCalledOnce();
      expect(h.apiOptions?.baseUrl).toBe('https://origin.test');
      expect(h.apiOptions?.headers?.()).toMatchObject({ 'x-tenant': 'acme' });
      h.apiOptions = null;
      process.env['TASKOID_ORIGIN'] = 'https://origin-env.test';
      process.env['TASKOID_WORKSPACE'] = 'acme';
      await run('health');
      expect(client()?.baseUrl).toBe('https://origin-env.test');
      expect(client()?.headers?.()).toMatchObject({ 'x-tenant': 'acme' });
      expect(process.exitCode).not.toBe(2);
    } finally {
      delete process.env['TASKOID_ORIGIN'];
      delete process.env['TASKOID_WORKSPACE'];
    }
  });

  it('rejects an invalid winning env value and names it', async () => {
    process.env['TASKOID_ORIGIN'] = 'not a url';
    try {
      await run('--json', 'health');
      expect(soleJson()).toMatchObject({ ok: false, code: 'validation', details: { fieldErrors: { TASKOID_ORIGIN: [expect.any(String)] } } });
      expect(process.exitCode).toBe(2);
      expect(h.api.health).not.toHaveBeenCalled();
    } finally {
      delete process.env['TASKOID_ORIGIN'];
    }
  });

  it('reports an invalid origin and an invalid workspace in one envelope', async () => {
    await run('--json', '--origin', 'not a url', '--workspace', 'Bad Slug', 'health');
    expect(soleJson()).toMatchObject({
      ok: false,
      code: 'validation',
      details: { fieldErrors: { '--origin': [expect.any(String)], '--workspace': [expect.any(String)] } },
    });
    expect(process.exitCode).toBe(2);
    expect(h.api.health).not.toHaveBeenCalled();
  });

  it('drops a trailing slash from --origin and TASKOID_ORIGIN before building the client', async () => {
    const client = () => h.apiOptions;
    await run('--origin', 'http://localhost:46317/', 'health');
    expect(h.apiOptions?.baseUrl).toBe('http://localhost:46317');
    expect(h.authBaseUrl).toBe('http://localhost:46317');
    h.apiOptions = null;
    process.env['TASKOID_ORIGIN'] = 'https://env.example/taskoid//';
    try {
      await run('health');
      expect(client()?.baseUrl).toBe('https://env.example/taskoid');
    } finally {
      delete process.env['TASKOID_ORIGIN'];
    }
  });

  it('rejects a non-URL --origin and a non-slug --workspace with exit 2', async () => {
    await run('--json', '--origin', 'nope', 'health');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(process.exitCode).toBe(2);
    logSpy.mockClear();
    await run('--json', '--workspace', 'Not A Slug', 'health');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(h.api.health).not.toHaveBeenCalled();
  });

  it('--quiet silences human success output but never errors or --json', async () => {
    await run('--quiet', 'health');
    expect(logSpy).not.toHaveBeenCalled();
    await run('--quiet', '--json', 'health');
    expect(logSpy).toHaveBeenCalledOnce();
    h.api.health.mockResolvedValue(err(appError('unavailable', 'down')));
    await run('--quiet', 'health');
    expect(errorSpy).toHaveBeenCalledWith('error(unavailable): down');
    expect(process.exitCode).toBe(8);
  });

  it('a global --dry-run before the command reaches every write it supports', async () => {
    h.api.createTask.mockResolvedValue(ok({ dryRun: true, result: { task: { ref: 'INB-1' } }, changes: [{}], warnings: ['heads up'] }));
    await run('--dry-run', 'task', 'add', 'Preview');
    expect(h.api.createTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Preview' }), true);
    expect(logSpy).toHaveBeenCalledWith('dry run: 1 change(s) planned, nothing applied\nwarning: heads up');
    h.api.updateWorkspace.mockResolvedValue(ok({ dryRun: true }));
    await run('--dry-run', 'workspace', 'update', '--locale', 'pl');
    expect(h.api.updateWorkspace).toHaveBeenCalledWith({ locale: 'pl' }, undefined, true);
    await run('--dry-run', 'project', 'create', '--key', 'ONE', '--name', 'One');
    expect(h.api.projectCreate).toHaveBeenCalledWith(expect.objectContaining({ key: 'ONE', name: 'One' }), true);
    await run('project', 'delete', catalogId, '--dry-run');
    expect(h.api.projectDelete).toHaveBeenCalledWith(catalogId, {}, true);
    await run('audit', 'revert', 'aud_01kc000000e008000000000001', '--dry-run');
    expect(h.api.revertAudit).toHaveBeenCalledWith('aud_01kc000000e008000000000001', true);
  });
});

describe('--dry-run fails closed on commands without a preview', () => {
  it.each([
    ['member remove', ['--json', 'member', 'remove', 'member-1', '--dry-run'], () => h.api.removeMember],
    ['account change-password', ['--json', '--dry-run', 'account', 'change-password', '--current-password', 'old-pass-1234', '--new-password', 'new-pass-1234'], () => h.auth.changePassword],
    ['todo add', ['--json', 'todo', 'add', 'Buy', 'milk', '--dry-run'], () => h.api.addTodo],
  ] as const)('%s --dry-run answers validation (exit 2) and sends nothing', async (path, argv, called) => {
    h.api.removeMember.mockReset().mockResolvedValue(ok({ memberId: 'member-1', deleted: { members: 1 } }));
    await run(...argv);
    expect(called()).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: `--dry-run is not supported by "${path}"; nothing was sent` });
    expect(process.exitCode).toBe(2);
  });

  it('prints one human error line for a read given --dry-run and calls nothing', async () => {
    await run('--dry-run', 'health');
    expect(h.api.health).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledExactlyOnceWith('error(validation): --dry-run is not supported by "health"; nothing was sent');
    expect(process.exitCode).toBe(2);
  });

  it('still applies a non-previewable write without --dry-run', async () => {
    h.api.removeMember.mockReset().mockResolvedValue(ok({ memberId: 'member-1', deleted: { members: 1 } }));
    await run('--json', 'member', 'remove', 'member-1');
    expect(h.api.removeMember).toHaveBeenCalledExactlyOnceWith({ id: 'member-1' });
    expect(process.exitCode).toBe(0);
  });
});

describe('status-set and section project scope', () => {
  it('resolves --project by key and keeps --project-id as an alias', async () => {
    h.api.projects.mockResolvedValue(ok({ items: [{ id: catalogId, key: 'WEB' }], nextCursor: null }));
    await run('status-set', 'list', '--project', 'web');
    expect(h.api.statuses).toHaveBeenCalledWith({ projectId: catalogId });
    await run('section', 'create', '--project-id', catalogId, '--name', 'Copy');
    expect(h.api.sectionCreate).toHaveBeenCalledWith({ projectId: catalogId, name: 'Copy' }, false);
    await run('status', 'add', '--project', 'WEB', '--name', 'QA', '--category', 'started');
    expect(h.api.statusCreate).toHaveBeenCalledWith(expect.objectContaining({ projectId: catalogId, name: 'QA', category: 'started' }), false);
  });

  it('answers validation (exit 2) for a missing or unknown project before listing', async () => {
    await run('--json', 'section', 'list');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: '--project <KEY|prj_> is required' });
    expect(process.exitCode).toBe(2);
    logSpy.mockClear();
    h.api.projects.mockResolvedValue(ok({ items: [], nextCursor: null }));
    await run('--json', 'status-set', 'create', '--project', 'NOPE', '--name', 'QA');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    expect(h.api.statusCreate).not.toHaveBeenCalled();
  });

  it('accepts --project on get and write verbs and refuses an entity from another project before writing', async () => {
    const otherProject = 'prj_01kc000000e008000000000099';
    const sectionId = 'sec_01kc000000e008000000000001';
    h.api.projects.mockResolvedValue(ok({ items: [{ id: catalogId, key: 'WEB' }], nextCursor: null }));
    h.api.statusGet.mockResolvedValue(ok({ id: statusId, projectId: catalogId, name: 'Todo', category: 'unstarted' }));
    h.api.sectionGet.mockResolvedValue(ok({ id: sectionId, projectId: catalogId, name: 'Copy' }));
    h.api.statusUpdate.mockResolvedValue(ok({ id: statusId, projectId: catalogId, name: 'Review', category: 'started' }));
    await run('status-set', 'update', statusId, '--project', 'WEB', '--name', 'Review');
    expect(h.api.statusUpdate).toHaveBeenCalledWith(statusId, { name: 'Review' }, false);
    await run('status-set', 'delete', statusId, '--project-id', catalogId);
    expect(h.api.statusDelete).toHaveBeenCalledWith(statusId, {}, false);
    await run('status-set', 'get', statusId, '--project', 'web');
    expect(h.api.statusGet).toHaveBeenCalledWith(statusId);
    await run('section', 'update', sectionId, '--project', 'WEB', '--name', 'Copywriting');
    expect(h.api.sectionUpdate).toHaveBeenCalledWith(sectionId, { name: 'Copywriting' }, false);
    await run('section', 'archive', sectionId, '--project', 'WEB');
    expect(h.api.sectionArchive).toHaveBeenCalledWith(sectionId, {}, false);
    await run('section', 'get', sectionId, '--project', 'WEB');
    expect(h.api.sectionGet).toHaveBeenCalledWith(sectionId);

    for (const fn of [h.api.statusUpdate, h.api.statusDelete, h.api.sectionDelete]) fn.mockClear();
    logSpy.mockClear();
    await run('--json', 'status-set', 'update', statusId, '--project', otherProject, '--name', 'Review');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: `${statusId} is not in project ${otherProject}` });
    expect(process.exitCode).toBe(2);
    logSpy.mockClear();
    await run('--json', 'section', 'delete', sectionId, '--project', otherProject);
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    logSpy.mockClear();
    await run('--json', 'section', 'get', sectionId, '--project', otherProject);
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
    logSpy.mockClear();
    h.api.projects.mockResolvedValue(ok({ items: [], nextCursor: null }));
    await run('--json', 'status-set', 'delete', statusId, '--project', 'NOPE');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: 'Project key not found' });
    logSpy.mockClear();
    await run('--json', 'status-set', 'get', statusId, '--project', 'NOPE');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: 'Project key not found' });
    logSpy.mockClear();
    h.api.sectionGet.mockResolvedValue(err(appError('not_found', 'gone')));
    h.api.sectionUpdate.mockClear();
    h.api.sectionUpdate.mockResolvedValue(err(appError('not_found', 'gone')));
    await run('--json', 'section', 'update', sectionId, '--project', catalogId, '--name', 'X');
    expect(h.api.sectionUpdate).toHaveBeenCalledWith(sectionId, { name: 'X' }, false);
    expect(soleJson()).toMatchObject({ ok: false, code: 'not_found' });
    expect(h.api.statusUpdate).not.toHaveBeenCalled();
    expect(h.api.statusDelete).not.toHaveBeenCalled();
    expect(h.api.sectionDelete).not.toHaveBeenCalled();
  });

  it('prints one line per row and a more hint for further pages', async () => {
    h.api.statuses.mockResolvedValue(ok({ items: [{ id: statusId, name: 'Todo', category: 'unstarted' }], nextCursor: 'next' }));
    await run('status-set', 'list', '--project', catalogId);
    expect(logSpy).toHaveBeenCalledWith(`Todo\tunstarted\t(${statusId})\nmore: taskoid status-set list --project ${catalogId} --cursor next`);
    h.api.sections.mockResolvedValue(ok({ items: [], nextCursor: null }));
    await run('section', 'list', '--project', catalogId);
    expect(logSpy).toHaveBeenCalledWith('no sections');
  });
});

describe('more hints keep the filters and page size', () => {
  const moreLine = (): string => String(logSpy.mock.calls.at(-1)?.[0]).split('\n').find((line) => line.startsWith('more: ')) ?? '';

  it('project, status-set and section lists carry --include-archived and --limit into the next page', async () => {
    h.api.projects.mockResolvedValue(ok({ items: [{ ...catalogItem, id: catalogId, key: 'WEB' }], nextCursor: 'p2' }));
    await run('project', 'list', '--include-archived', '--limit', '1');
    expect(moreLine()).toBe('more: taskoid project list --include-archived --limit 1 --cursor p2');
    h.api.projects.mockClear();
    await run(...moreLine().replace('more: taskoid ', '').split(' '));
    expect(h.api.projects).toHaveBeenCalledWith({ includeArchived: 'true', limit: 1, cursor: 'p2' });

    h.api.statuses.mockResolvedValue(ok({ items: [{ id: statusId, name: 'Todo', category: 'unstarted' }], nextCursor: 's2' }));
    await run('status-set', 'list', '--project', catalogId, '--include-archived', '--limit', '1');
    expect(moreLine()).toBe(`more: taskoid status-set list --project ${catalogId} --include-archived --limit 1 --cursor s2`);
    h.api.statuses.mockClear();
    await run(...moreLine().replace('more: taskoid ', '').split(' '));
    expect(h.api.statuses).toHaveBeenCalledWith({ projectId: catalogId, includeArchived: 'true', limit: 1, cursor: 's2' });

    h.api.sections.mockResolvedValue(ok({ items: [{ id: 'sec_01kc000000e008000000000001', name: 'Copy' }], nextCursor: 'c2' }));
    await run('section', 'list', '--project', catalogId, '--limit', '5');
    expect(moreLine()).toBe(`more: taskoid section list --project ${catalogId} --limit 5 --cursor c2`);
  });

  it('audit list keeps a non-default --limit', async () => {
    h.api.listAudit.mockResolvedValue(ok({ items: [{ seq: '1', action: 'task.create', entityId: 'tsk-first' }], nextCursor: 'seq_1' }));
    await run('audit', 'list', '--limit', '3');
    expect(moreLine()).toBe('more: taskoid audit list --limit 3 --cursor seq_1');
  });
});

describe('label update and aliases', () => {
  it('label update sends name and color; label create is also label add', async () => {
    const labelId = 'lbl_01kc000000e008000000000001';
    h.api.updateLabel.mockResolvedValue(ok({ id: labelId, name: 'Hot' }));
    await run('label', 'update', labelId, '--name', 'Hot', '--color', 'red');
    expect(h.api.updateLabel).toHaveBeenCalledWith(labelId, { name: 'Hot', color: 'red' }, false);
    expect(logSpy).toHaveBeenCalledWith(`updated: Hot\t(${labelId})`);
    h.api.addLabel.mockResolvedValue(ok({ id: labelId, name: 'Hot' }));
    await run('label', 'create', 'Hot');
    expect(h.api.addLabel).toHaveBeenCalledWith(expect.objectContaining({ name: 'Hot' }), false);
  });
});

describe('worklog commands', () => {
  const id = 'wl_01hw938nkre008000000000010';
  const taskId = 'tsk_01hw938nkre008000000000011';
  const log = { id, state: 'active', agentKind: 'codex', title: 'Pricing', nativeSessionId: 's-1', nativeThreadId: null, projectId: null, summary: 'Drafted' };
  const written = ok({ workLog: log });
  const projectId = 'prj_01hw938nkre008000000000012';
  beforeEach(() => {
    h.api.projects.mockResolvedValue(ok({ items: [{ ...catalogItem, id: projectId }], nextCursor: null }));
    for (const name of ['T3CODE_THREAD_ID', 'T3CODE_ENVIRONMENT_ID', 'ANTIGRAVITY_CONVERSATION_ID']) vi.stubEnv(name, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it('lists and shows work logs with human lines and resolved filters', async () => {
    h.api.listWorkLogs.mockReset().mockResolvedValueOnce(ok({ items: [log], nextCursor: 'next' }));
    await run('worklog', 'list', '--unrouted', '--state', 'active', '--limit', '1');
    expect(h.api.listWorkLogs).toHaveBeenLastCalledWith({ unrouted: 'true', state: 'active', limit: 1 });
    expect(String(logSpy.mock.calls.at(-1)?.[0])).toBe(`${id}\t[active]\tcodex\tPricing\tunrouted\nmore: taskoid worklog list --state active --unrouted --limit 1 --cursor next`);
    h.api.getTask.mockReset().mockResolvedValue(ok({ task: { id: taskId } }));
    h.api.listWorkLogs.mockResolvedValueOnce(ok({ items: [], nextCursor: 'next' })).mockResolvedValueOnce(ok({ items: [], nextCursor: null }));
    await run('worklog', 'list', '--project', 'one', '--task', 'ONE-1', '--routed', '--all', '--json');
    expect(h.api.listWorkLogs).toHaveBeenLastCalledWith({ projectId, taskId, unrouted: 'false', cursor: 'next' });
    h.api.listWorkLogs.mockResolvedValueOnce(ok({ items: [log], nextCursor: 'later' }));
    await run('worklog', 'list', '--task', 'ONE-1', '--limit', '1');
    expect(String(logSpy.mock.calls.at(-1)?.[0])).toBe(`${id}\t[active]\tcodex\tPricing\tunrouted\nmore: taskoid worklog list --task ONE-1 --limit 1 --cursor later`);
    const epicId = 'epc_01hw938nkre008000000000013';
    h.api.getEpic.mockResolvedValueOnce(ok({ id: epicId }));
    h.api.listWorkLogs.mockResolvedValueOnce(ok({ items: [log], nextCursor: 'later' }));
    await run('worklog', 'list', '--epic', 'E-1', '--limit', '1');
    expect(h.api.getEpic).toHaveBeenLastCalledWith('E-1');
    expect(h.api.listWorkLogs).toHaveBeenLastCalledWith({ epicId, limit: 1 });
    expect(String(logSpy.mock.calls.at(-1)?.[0])).toContain('more: taskoid worklog list --epic E-1 --limit 1 --cursor later');
    h.api.getWorkLog.mockReset().mockResolvedValue(ok({ ...log, projectId: 'prj_x', tasks: [{ taskId, relation: 'review' }],
      events: [{ occurredAt: '2026-12-01T10:00:00.000Z', eventName: 'turn.completed', sourceEventId: 'e-1' }] }));
    await run('worklog', 'show', id);
    expect(logSpy).toHaveBeenLastCalledWith(`${id}\t[active]\tcodex\tPricing\tprj_x\nDrafted\n  task ${taskId} (review)\n  2026-12-01T10:00:00.000Z turn.completed [e-1]`);
    await run('worklog', 'list', '--state', 'gone', '--json');
    expect(process.exitCode).toBe(2);
  });
  it('upserts with identity flags, a fields object and none-clearing', async () => {
    h.api.upsertWorkLog.mockReset().mockResolvedValue(written);
    await run('worklog', 'upsert', 'codex', 's-1', '--host', 'mac', '--thread', 't-1', '--local-sequence', '3', '--project', 'ONE',
      '--summary', 'none', '--fields', '{"modelServed":"opus","title":"From fields"}', '--title', 'From flag');
    expect(h.api.upsertWorkLog).toHaveBeenLastCalledWith('codex', 's-1', {
      host: 'mac', nativeThreadId: 't-1', localSequence: 3, projectId, summary: null, modelServed: 'opus', title: 'From flag',
    }, { dryRun: false });
    expect(logSpy).toHaveBeenLastCalledWith(`saved: ${id}\t[active]\tcodex\tPricing\tunrouted`);
    await run('worklog', 'upsert', 'codex', 's-1', '--project', 'none', '--dry-run', '--json');
    expect(h.api.upsertWorkLog).toHaveBeenLastCalledWith('codex', 's-1', { host: hostname().replace(/[^\x21-\x7e]/g, '').slice(0, 255) || 'unknown', projectId: null }, { dryRun: true });
    for (const fields of ['[1]', 'not json']) {
      await run('worklog', 'upsert', 'codex', 's-1', '--fields', fields, '--json');
      expect(process.exitCode).toBe(2);
    }
    await run('worklog', 'upsert', 'codex', 's-1', '--state', 'sleeping', '--json');
    expect(process.exitCode).toBe(2);
    await run('worklog', 'upsert', 'codex', 's-1', '--host', 'mac', '--if-match', '"4"', '--json');
    expect(h.api.upsertWorkLog).toHaveBeenLastCalledWith('codex', 's-1', { host: 'mac' }, { ifMatch: '"4"', dryRun: false });
    h.api.upsertWorkLog.mockClear();
    await run('worklog', 'upsert', 'codex', 's-1', '--if-match', 'nope', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.upsertWorkLog).not.toHaveBeenCalled();
  });
  it('updates, links, records events and routes', async () => {
    for (const fn of [h.api.updateWorkLog, h.api.routeWorkLog]) fn.mockReset().mockResolvedValue(written);
    await run('worklog', 'edit', id, '--state', 'ended', '--ended-at', '2026-12-01T11:00:00Z', '--if-match', '"2"', '--json');
    expect(h.api.updateWorkLog).toHaveBeenLastCalledWith(id, { state: 'ended', endedAt: '2026-12-01T11:00:00Z' }, { ifMatch: '"2"', dryRun: false });
    h.api.updateWorkLog.mockClear();
    await run('worklog', 'update', id, '--if-match', 'W/"2"', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.updateWorkLog).not.toHaveBeenCalled();
    h.api.getTask.mockReset().mockResolvedValue(ok({ task: { id: taskId } }));
    h.api.linkWorkLogTask.mockReset().mockResolvedValue(ok({ workLog: log, link: { taskId, relation: 'primary' } }));
    await run('worklog', 'link-task', id, 'ONE-1');
    expect(h.api.linkWorkLogTask).toHaveBeenLastCalledWith(id, taskId, { relation: 'primary' }, { dryRun: false });
    expect(logSpy).toHaveBeenLastCalledWith(`linked: ${taskId} (primary) to ${id}`);
    h.api.getTask.mockResolvedValue(err(appError('not_found', 'Task not found')));
    await run('worklog', 'link-task', id, 'ONE-9', '--json');
    expect(process.exitCode).toBe(5);
    h.api.getTask.mockResolvedValue(ok({ task: { id: taskId } }));
    await run('worklog', 'link-task', id, 'ONE-1', '--relation', 'review', '--if-match', '"3"', '--json');
    expect(h.api.linkWorkLogTask).toHaveBeenLastCalledWith(id, taskId, { relation: 'review' }, { ifMatch: '"3"', dryRun: false });
    h.api.addWorkLogEvent.mockReset().mockResolvedValue(ok({ workLog: log, event: { eventName: 'turn.completed', sourceEventId: 'e-1' }, duplicate: true }));
    await run('worklog', 'event', id, 'turn.completed', '--source-event-id', 'e-1', '--data', '{"turns":2}', '--summary', 'none', '--state', 'idle');
    expect(h.api.addWorkLogEvent).toHaveBeenLastCalledWith(id, { sourceEventId: 'e-1', eventName: 'turn.completed', summary: null, state: 'idle', data: { turns: 2 } }, { dryRun: false });
    expect(logSpy).toHaveBeenLastCalledWith(`duplicate: turn.completed [e-1] on ${id}`);
    await run('worklog', 'event', id, 'turn.completed', '--source-event-id', 'e-2', '--data', '"text"', '--json');
    expect(process.exitCode).toBe(2);
    await run('worklog', 'event', id, 'turn.started', '--source-event-id', 'e-3', '--local-sequence', '7', '--if-match', '"5"', '--json');
    expect(h.api.addWorkLogEvent).toHaveBeenLastCalledWith(id, { sourceEventId: 'e-3', eventName: 'turn.started', localSequence: 7 }, { ifMatch: '"5"', dryRun: false });
    await run('worklog', 'event', id, 'turn.started', '--source-event-id', 'e-4', '--local-sequence', '-1', '--json');
    expect(process.exitCode).toBe(2);
    await run('worklog', 'route', id, 'one', '--dry-run', '--json');
    expect(h.api.routeWorkLog).toHaveBeenLastCalledWith(id, projectId, { dryRun: true });
    await run('worklog', 'route', id, 'none');
    expect(h.api.routeWorkLog).toHaveBeenLastCalledWith(id, null, { dryRun: false });
    expect(logSpy).toHaveBeenLastCalledWith(`routed: ${id}\t[active]\tcodex\tPricing\tunrouted`);
    await run('worklog', 'route', id, 'one', '--if-match', '"6"', '--json');
    expect(h.api.routeWorkLog).toHaveBeenLastCalledWith(id, projectId, { ifMatch: '"6"', dryRun: false });
    h.api.routeWorkLog.mockClear();
    await run('worklog', 'route', id, 'none', '--if-match', 'W/"6"', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.routeWorkLog).not.toHaveBeenCalled();
  });
  it('captures the T3 thread and the Antigravity conversation unless told not to', async () => {
    h.api.upsertWorkLog.mockReset().mockResolvedValue(written);
    vi.stubEnv('T3CODE_THREAD_ID', 'thread-7');
    vi.stubEnv('T3CODE_ENVIRONMENT_ID', 'env-7');
    await run('worklog', 'upsert', 'claude-code', 's-1', '--host', 'mac', '--json');
    expect(h.api.upsertWorkLog).toHaveBeenLastCalledWith('claude-code', 's-1', { host: 'mac', t3ThreadId: 'thread-7', t3EnvironmentId: 'env-7' }, { dryRun: false });
    await run('worklog', 'upsert', 'claude-code', 's-1', '--host', 'mac', '--fields', '{"t3ThreadId":"thread-own"}', '--json');
    expect(h.api.upsertWorkLog).toHaveBeenLastCalledWith('claude-code', 's-1', { host: 'mac', t3ThreadId: 'thread-own', t3EnvironmentId: 'env-7' }, { dryRun: false });
    await run('worklog', 'upsert', 'claude-code', 's-1', '--host', 'mac', '--no-capture', '--json');
    expect(h.api.upsertWorkLog).toHaveBeenLastCalledWith('claude-code', 's-1', { host: 'mac' }, { dryRun: false });
    vi.stubEnv('T3CODE_THREAD_ID', 't3-thread://env-7/thread-7');
    h.api.upsertWorkLog.mockClear();
    await run('worklog', 'upsert', 'claude-code', 's-1', '--host', 'mac', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.upsertWorkLog).not.toHaveBeenCalled();
    vi.stubEnv('T3CODE_THREAD_ID', undefined);
    await run('worklog', 'upsert', 'antigravity', '-', '--host', 'mac', '--hook-payload', '{"conversationId":"conv-1","workspaceRoot":"/work/repo"}', '--cwd', '/work/repo/web', '--json');
    expect(h.api.upsertWorkLog).toHaveBeenLastCalledWith('antigravity', 'conv-1', { host: 'mac', repoRoot: '/work/repo', cwd: '/work/repo/web' }, { dryRun: false });
    vi.stubEnv('ANTIGRAVITY_CONVERSATION_ID', 'conv-env');
    await run('worklog', 'upsert', 'antigravity', '-', '--host', 'mac', '--json');
    expect(h.api.upsertWorkLog).toHaveBeenLastCalledWith('antigravity', 'conv-env', { host: 'mac' }, { dryRun: false });
    h.api.upsertWorkLog.mockClear();
    for (const argv of [['antigravity', '-', '--no-capture'], ['codex', '-'], ['antigravity', 's-1', '--hook-payload', '[1]']]) {
      await run('worklog', 'upsert', ...argv, '--host', 'mac', '--json');
      expect(process.exitCode).toBe(2);
    }
    expect(h.api.upsertWorkLog).not.toHaveBeenCalled();
  });
  it('links a T3 thread, prints the open action and manages host mappings', async () => {
    h.api.linkWorkLogThread.mockReset().mockResolvedValue(written);
    const url = 'https://app.t3.codes/threads/env-1/thread-1';
    await run('worklog', 'link-thread', id, url, '--if-match', '"2"');
    expect(h.api.linkWorkLogThread).toHaveBeenLastCalledWith(id, url, { ifMatch: '"2"', dryRun: false });
    expect(logSpy).toHaveBeenLastCalledWith(`linked: ${id}\t[active]\tcodex\tPricing\tunrouted`);
    h.api.linkWorkLogThread.mockClear();
    await run('worklog', 'link-thread', id, 't3-thread://env-1/thread-1', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.linkWorkLogThread).not.toHaveBeenCalled();
    const terminal = { kind: 'terminal', agentKind: 'codex', sessionId: 's-1', host: 'mbp', cwd: '/work', argv: ['codex', 'resume', 's-1'] };
    h.api.getWorkLog.mockReset().mockResolvedValue(ok({ ...log, open: terminal }));
    await run('worklog', 'open', id, '--print', '--local-host', 'studio');
    expect(logSpy).toHaveBeenLastCalledWith('Resume on mbp in /work: codex resume s-1');
    await run('worklog', 'open', id, '--local-host', 'mbp');
    expect(logSpy).toHaveBeenLastCalledWith('Resume in /work (not a directory under a trusted root, not run): codex resume s-1');
    h.api.getWorkLog.mockResolvedValue(ok({ ...log, open: { kind: 'url', url } }));
    logSpy.mockClear();
    await run('worklog', 'open', id, '--print', '--platform', 'linux', '--json');
    expect(soleJson()).toEqual({ ok: true, data: { open: { kind: 'url', url }, step: { kind: 'run', argv: ['xdg-open', url], cwd: null }, ran: false } });
    await run('worklog', 'open', id, '--print', '--platform', 'beos', '--json');
    expect(process.exitCode).toBe(2);
    h.api.getWorkLog.mockResolvedValue(err(appError('not_found', 'Work log not found')));
    await run('worklog', 'open', id, '--json');
    expect(process.exitCode).toBe(5);
    const mapping = { host: 'mbp', environmentId: 'env-1', version: 1, updatedAt: '2026-12-07T10:00:00.000Z' };
    h.api.mapT3Host.mockReset().mockResolvedValue(ok({ mapping }));
    await run('t3', 'map-host', 'mbp', url);
    expect(h.api.mapT3Host).toHaveBeenLastCalledWith('mbp', 'env-1', { dryRun: false });
    expect(logSpy).toHaveBeenLastCalledWith('mapped: mbp -> env-1');
    await run('t3', 'map-host', 'mbp', 'env-2', '--dry-run', '--json');
    expect(h.api.mapT3Host).toHaveBeenLastCalledWith('mbp', 'env-2', { dryRun: true });
    h.api.mapT3Host.mockClear();
    await run('t3', 'map-host', 'mbp', 'env 2', '--json');
    expect(process.exitCode).toBe(2);
    expect(h.api.mapT3Host).not.toHaveBeenCalled();
    h.api.listT3HostMappings.mockReset().mockResolvedValueOnce(ok({ items: [mapping] })).mockResolvedValueOnce(ok({ items: [] }));
    await run('t3', 'host-mappings');
    expect(logSpy).toHaveBeenLastCalledWith('mbp\tenv-1');
    await run('t3', 'host-mappings');
    expect(logSpy).toHaveBeenLastCalledWith('no host mappings');
    h.api.unmapT3Host.mockReset().mockResolvedValue(ok({ mapping }));
    await run('t3', 'unmap-host', 'mbp');
    expect(h.api.unmapT3Host).toHaveBeenLastCalledWith('mbp', { dryRun: false });
    expect(logSpy).toHaveBeenLastCalledWith('unmapped: mbp');
  });
});

describe('status, doctor and schema commands', () => {
  let dir: string;
  const health = { status: 'ok' as const, database: 'up', version: '1.2.3' };
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-diag-')));
    vi.stubEnv('T3CODE_THREAD_ID', 'thread-a');
    vi.stubEnv('ANTIGRAVITY_CONVERSATION_ID', '');
    h.api.health.mockResolvedValue(ok(health));
    h.api.healthLive.mockResolvedValue(ok({ status: 'ok', version: '1.2.3' }));
    h.api.healthReady.mockResolvedValue(ok(health));
    h.api.listWorkLogs.mockReset().mockResolvedValue(ok({ items: [], nextCursor: null }));
    h.api.currentMe.mockResolvedValue(ok({ email: 'me@example.test', workspace: { id: 'wsp_test', name: 'Home', locale: 'pl' } }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  const clientError = (error: AppError, path: string) => ({ ...toProblem(error, { instance: path, requestId: 'req_test' }), message: error.message });
  const networkError = (path: string) => clientError(appError('internal', `Network error calling ${path}: fetch failed`, { transport: 'network' }), path);
  const inDirectory = async (...args: string[]): Promise<void> => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      await run(...args);
    } finally {
      process.chdir(cwd);
    }
  };

  it('inspects an outbox offline without modifying files and reports blocked entries in status and doctor', async () => {
    const root = join(dir, 'queue');
    const entries = join(root, 'entries');
    mkdirSync(entries, { recursive: true });
    const broken = join(entries, 'broken.json');
    writeFileSync(broken, 'private bytes');
    await inDirectory('--json', 'sync', '--list', '--outbox-dir', root);
    expect(soleJson()).toMatchObject({ ok: true, data: { total: 1, blocked: 1, items: [] } });
    expect(h.api.healthLive).not.toHaveBeenCalled();
    expect(readFileSync(broken, 'utf8')).toBe('private bytes');
    expect(() => readFileSync(join(root, 'installation.json'))).toThrow();
    logSpy.mockClear();
    await inDirectory('--json', 'status', '--outbox-dir', root);
    expect(soleJson()).toMatchObject({ ok: true, data: { outbox: { pending: 0, parked: 0, blocked: 1 } } });
    logSpy.mockClear();
    await inDirectory('--json', 'doctor', '--outbox-dir', root);
    expect(soleJson()).toMatchObject({ ok: false, code: 'conflict', details: { outbox: { blocked: 1 } } });
    expect(process.exitCode).toBe(6);
  });

  it.each([['--list', '--replay', 'a'.repeat(64)], ['--replay', 'a'.repeat(64)], ['--replay', '../bad'], ['--confirm-log', 'wl_invalid']])(
    'rejects unsafe sync arguments: %s', async (...args) => {
      await inDirectory('--json', 'sync', ...args);
      expect(soleJson()).toMatchObject({ ok: false, code: 'validation' });
      expect(process.exitCode).toBe(2);
    });

  it('status reports the server and the session WorkLog lookup and exits 0', async () => {
    await inDirectory('--json', 'status');
    expect(soleJson()).toEqual({ ok: true, data: expect.objectContaining({
      origin: 'http://localhost:46317', serverReachable: true, serverReady: true, database: 'up', currentWorkLogId: null,
      workLogSource: null, warnings: ['No WorkLog found for the current T3 thread'],
    }) });
    expect(h.api.listWorkLogs).toHaveBeenCalledWith({ limit: 200 }, expect.any(AbortSignal));
    expect(process.exitCode).toBe(0);
    logSpy.mockClear();
    await inDirectory('status');
    expect(String(logSpy.mock.calls[0]?.[0])).toContain('http://localhost:46317');
  });

  it('status stays exit 0 when the server is unreachable', async () => {
    h.api.healthLive.mockResolvedValue(err(networkError('/api/health/live')));
    h.api.health.mockResolvedValue(err(networkError('/api/health')));
    h.api.healthReady.mockResolvedValue(err(networkError('/api/health/ready')));
    await inDirectory('--json', 'status');
    expect(soleJson()).toEqual({ ok: true, data: expect.objectContaining({ serverReachable: false, currentWorkLogId: null }) });
    expect(h.api.listWorkLogs).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it('doctor exits 0 with warnings only and with the taxonomy code on a failure', async () => {
    await inDirectory('--json', 'doctor');
    expect(soleJson()).toMatchObject({ ok: true, data: { healthy: true, checks: expect.arrayContaining([
      expect.objectContaining({ id: 'token-expiry', status: 'not_applicable', message: 'no stored token: run `taskoid login`' }),
    ]) } });
    expect(process.exitCode).toBe(0);
    logSpy.mockClear();
    h.api.currentMe.mockResolvedValue(err(clientError(appError('unauthorized', 'Sign in first'), '/api/v1/me')));
    await inDirectory('--json', 'doctor', '--server');
    expect(soleJson()).toMatchObject({ ok: false, code: 'unauthorized', detail: expect.stringContaining('doctor: 1 check failed (auth)') });
    expect(h.api.healthReady).toHaveBeenCalled();
    expect(process.exitCode).toBe(3);
  });

  it('doctor prints its checks before the error line in human mode', async () => {
    h.api.healthLive.mockResolvedValue(err(networkError('/api/health/live')));
    h.api.health.mockResolvedValue(err(networkError('/api/health')));
    await inDirectory('doctor');
    expect(String(logSpy.mock.calls[0]?.[0])).toMatch(/FAIL reachability/u);
    expect(process.exitCode).toBe(8);
  });

  it('schema prints a command schema, the list, and taxonomy errors without touching the API', async () => {
    await run('--json', 'schema', 'task', 'add');
    expect(soleJson()).toMatchObject({ ok: true, data: { command: 'task.add', operationId: 'tasksCreate', input: { type: 'object' } } });
    logSpy.mockClear();
    await run('--json', 'schema', '--list');
    expect(soleJson()).toMatchObject({ ok: true, data: { commands: expect.arrayContaining([expect.objectContaining({ command: 'task.add' })]) } });
    logSpy.mockClear();
    await run('schema', 'task.show');
    expect(JSON.parse(String(logSpy.mock.calls[0]?.[0]))).toMatchObject({ operationId: 'taskGet' });
    await run('--json', 'schema');
    expect(process.exitCode).toBe(2);
    await run('--json', 'schema', 'task.fly');
    expect(process.exitCode).toBe(5);
    expect(h.api.health).not.toHaveBeenCalled();
  });
});

describe('repo resolve and migrate todoist-json commands', () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-local-')));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const todoistFile = (path: string, value: unknown): void => {
    mkdirSync(join(path, '.claude'), { recursive: true });
    writeFileSync(join(path, '.claude', 'todoist.json'), JSON.stringify(value));
  };
  const inDirectory = async (directory: string, ...args: string[]): Promise<void> => {
    const cwd = process.cwd();
    process.chdir(directory);
    try {
      await run(...args);
    } finally {
      process.chdir(cwd);
    }
  };

  it('resolves a shared directory without picking a project and prints candidates', async () => {
    writeFileSync(join(dir, '.taskoid.json'), JSON.stringify({ version: 1, workspaceId: 'acme', mode: 'shared', routes: [{ projectId: 'prj_1', label: 'Book' }] }));
    await run('repo', 'resolve', '--cwd', dir, '--json');
    expect(soleJson()).toEqual({ ok: true, data: expect.objectContaining({ status: 'shared', candidates: [{ projectId: 'prj_1', label: 'Book' }] }) });
    expect(process.exitCode).toBe(0);
    logSpy.mockClear();
    await run('repo', 'resolve', '--cwd', dir);
    expect(logSpy).toHaveBeenCalledWith(`shared: 1 candidate(s), none picked (${join(dir, '.taskoid.json')})\n  prj_1\tBook`);
    expect(h.api.health).not.toHaveBeenCalled();
  });

  it('prints one line per resolution status', async () => {
    await run('repo', 'resolve', '--cwd', dir);
    expect(logSpy).toHaveBeenLastCalledWith(`unmapped: no .taskoid.json for ${dir}`);
    writeFileSync(join(dir, '.taskoid.json'), JSON.stringify({ version: 1, declined: true, askedAt: '2026-11-07' }));
    await run('repo', 'resolve', '--cwd', dir);
    expect(logSpy).toHaveBeenLastCalledWith(`declined on 2026-11-07 (${join(dir, '.taskoid.json')})`);
    writeFileSync(join(dir, '.taskoid.json'), JSON.stringify({ version: 1, workspaceId: 'acme', mode: 'project', projectId: 'prj_1' }));
    await run('repo', 'resolve', '--cwd', dir);
    expect(logSpy).toHaveBeenLastCalledWith(`project prj_1 in workspace acme (${join(dir, '.taskoid.json')})`);
  });

  it('defaults to the current directory', async () => {
    await inDirectory(dir, 'repo', 'resolve', '--json');
    expect(soleJson()).toMatchObject({ ok: true, data: { status: 'unmapped', cwd: dir } });
  });

  it('exits 2 on an invalid .taskoid.json or a missing directory', async () => {
    writeFileSync(join(dir, '.taskoid.json'), JSON.stringify({ version: 1, workspaceId: 'acme', mode: 'project', projectId: 'p', sensitivity: 'private' }));
    await run('repo', 'resolve', '--cwd', dir, '--json');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: `Invalid .taskoid.json: ${join(dir, '.taskoid.json')}`, details: { issues: [expect.stringContaining('sensitivity')] } });
    expect(process.exitCode).toBe(2);
    logSpy.mockClear();
    await run('repo', 'resolve', '--cwd', join(dir, 'missing'), '--json');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: `--cwd is not a directory: ${join(dir, 'missing')}` });
    expect(process.exitCode).toBe(2);
  });

  it('previews a migration with the root workspace and origin flags, then writes it', async () => {
    todoistFile(dir, { projectId: 'a', projectName: 'A', sensitive: true });
    await run('migrate', 'todoist-json', dir, '--workspace', 'acme', '--origin', 'https://taskoid.example/api', '--json');
    expect(soleJson()).toMatchObject({
      ok: true,
      data: {
        write: false,
        items: [{ status: 'convert', write: 'dry-run', taskoidJson: { origin: 'https://taskoid.example', workspaceId: 'acme', projectId: 'a' } }],
        counts: { convert: 1, written: 0 },
      },
    });
    await run('migrate', 'todoist-json', dir, '--tenant', 'acme', '--write', '--dry-run');
    expect(() => readFileSync(join(dir, '.taskoid.json'))).toThrow();
    logSpy.mockClear();
    await run('migrate', 'todoist-json', dir, '--workspace', 'acme', '--write');
    expect(logSpy).toHaveBeenCalledWith([
      `invalid\tskipped\t${join(dir, '.claude', 'todoist.json')} -> ${join(dir, '.taskoid.json')}`,
      '  Writing needs Taskoid project ids; pass --project-map',
      'written: convert 0, duplicate 0, conflict 0, invalid 1, written 0, unchanged 0, targetExists 0',
    ].join('\n'));
    expect(() => readFileSync(join(dir, '.taskoid.json'))).toThrow();
    const map = join(dir, 'map.json');
    writeFileSync(map, JSON.stringify({ a: 'prj_01j2g00000e008000000000001' }));
    logSpy.mockClear();
    await run('migrate', 'todoist-json', dir, '--workspace', 'acme', '--project-map', map, '--write');
    expect(logSpy).toHaveBeenCalledWith([
      `convert\twritten\t${join(dir, '.claude', 'todoist.json')} -> ${join(dir, '.taskoid.json')}`,
      '  warning(sensitive-dropped) $.sensitive: Sensitivity (true) is a project property on the server; set it on the Taskoid project, not in .taskoid.json',
      'written: convert 1, duplicate 0, conflict 0, invalid 0, written 1, unchanged 0, targetExists 0',
    ].join('\n'));
    expect(JSON.parse(readFileSync(join(dir, '.taskoid.json'), 'utf8'))).toEqual({ version: 1, workspaceId: 'acme', mode: 'project', projectId: 'prj_01j2g00000e008000000000001', displayName: 'A' });
  });

  it('remaps project ids and reports an invalid file without failing the run', async () => {
    const map = join(dir, 'map.json');
    writeFileSync(map, JSON.stringify({ a: 'prj_a' }));
    todoistFile(join(dir, 'one'), { projectId: 'a' });
    todoistFile(join(dir, 'two'), { projectId: 'b' });
    await run('migrate', 'todoist-json', join(dir, 'one'), join(dir, 'two'), '--workspace', 'acme', '--project-map', map);
    expect(logSpy).toHaveBeenLastCalledWith([
      `convert\tdry-run\t${join(dir, 'one', '.claude', 'todoist.json')} -> ${join(dir, 'one', '.taskoid.json')}`,
      `invalid\tskipped\t${join(dir, 'two', '.claude', 'todoist.json')} -> ${join(dir, 'two', '.taskoid.json')}`,
      '  Project map is incomplete',
      'dry run: convert 1, duplicate 0, conflict 0, invalid 1, written 0, unchanged 0, targetExists 0',
    ].join('\n'));
    expect(process.exitCode).toBe(0);
  });

  it('describes duplicates and conflicts of one target', async () => {
    const repo = join(dir, 'repo');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
    todoistFile(repo, { projectId: 'a' });
    todoistFile(join(repo, 'same'), { projectId: 'a' });
    todoistFile(join(repo, 'other'), { projectId: 'b' });
    await inDirectory(repo, 'migrate', 'todoist-json', '--workspace', 'acme');
    expect(logSpy).toHaveBeenLastCalledWith([
      `convert\tdry-run\t${join(repo, '.claude', 'todoist.json')} -> ${join(repo, '.taskoid.json')}`,
      '  warning(project-id-kept) $.projectId: No project map given; the Todoist project id a was kept as is',
      `conflict\tskipped\t${join(repo, 'other', '.claude', 'todoist.json')} -> ${join(repo, '.taskoid.json')}`,
      '  warning(project-id-kept) $.projectId: No project map given; the Todoist project id b was kept as is',
      `  differs from ${join(repo, '.claude', 'todoist.json')}, which wins`,
      `duplicate\tskipped\t${join(repo, 'same', '.claude', 'todoist.json')} -> ${join(repo, '.taskoid.json')}`,
      '  warning(project-id-kept) $.projectId: No project map given; the Todoist project id a was kept as is',
      `  same mapping as ${join(repo, '.claude', 'todoist.json')}`,
      'dry run: convert 1, duplicate 1, conflict 1, invalid 0, written 0, unchanged 0, targetExists 0',
    ].join('\n'));
  });

  it('exits 2 on a bad project map, a bad origin or a missing path', async () => {
    const map = join(dir, 'map.json');
    for (const [content, message] of [['{ nope', '--project-map is not readable JSON'], ['{"a":""}', '--project-map must map Todoist project ids to Taskoid project ids']] as const) {
      writeFileSync(map, content);
      logSpy.mockClear();
      await run('migrate', 'todoist-json', dir, '--project-map', map, '--json');
      expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: expect.stringContaining(message) });
      expect(process.exitCode).toBe(2);
    }
    logSpy.mockClear();
    await run('migrate', 'todoist-json', join(dir, 'missing'), '--json');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: `Path not found: ${join(dir, 'missing')}` });
    logSpy.mockClear();
    await run('migrate', 'todoist-json', dir, '--origin', 'not a url', '--json');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: '--origin must be a valid URL' });
    expect(process.exitCode).toBe(2);

    const pipe = join(dir, 'map.pipe');
    execFileSync('mkfifo', [pipe]);
    logSpy.mockClear();
    await run('migrate', 'todoist-json', dir, '--project-map', pipe, '--json');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: '--project-map must be a regular file' });
    expect(process.exitCode).toBe(2);

    const mapDir = join(dir, 'map-dir');
    mkdirSync(mapDir);
    logSpy.mockClear();
    await run('migrate', 'todoist-json', dir, '--project-map', mapDir, '--json');
    expect(soleJson()).toMatchObject({ ok: false, code: 'validation', detail: '--project-map must be a regular file' });
    expect(process.exitCode).toBe(2);
  });

  it('prints conflict without a winner when disagreeing worktrees have no main mapping', async () => {
    const repo = join(dir, 'wt-conflict-cli');
    const wtOne = join(dir, 'wt-conflict-1');
    const wtTwo = join(dir, 'wt-conflict-2');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.name=taskoid', '-c', 'user.email=taskoid@example.test', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['worktree', 'add', '-q', wtOne], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['worktree', 'add', '-q', wtTwo], { cwd: repo, stdio: 'ignore' });
    todoistFile(wtOne, { projectId: 'a' });
    todoistFile(wtTwo, { projectId: 'b' });
    await run('migrate', 'todoist-json', wtOne, wtTwo, '--workspace', 'acme');
    expect(logSpy).toHaveBeenLastCalledWith([
      `conflict\tskipped\t${join(wtOne, '.claude', 'todoist.json')} -> ${join(repo, '.taskoid.json')}`,
      '  warning(project-id-kept) $.projectId: No project map given; the Todoist project id a was kept as is',
      `  disagrees with ${join(wtTwo, '.claude', 'todoist.json')}; nothing written`,
      `conflict\tskipped\t${join(wtTwo, '.claude', 'todoist.json')} -> ${join(repo, '.taskoid.json')}`,
      '  warning(project-id-kept) $.projectId: No project map given; the Todoist project id b was kept as is',
      `  disagrees with ${join(wtOne, '.claude', 'todoist.json')}; nothing written`,
      'dry run: convert 0, duplicate 0, conflict 2, invalid 0, written 0, unchanged 0, targetExists 0',
    ].join('\n'));
  });

  it('keeps explicit broken symlinks as per-item invalid and preserves winner notices for repository duplicates', async () => {
    const valid = join(dir, 'sym-batch-valid');
    todoistFile(valid, { projectId: 'a' });
    const holder = join(dir, 'sym-batch-broken');
    mkdirSync(join(holder, '.claude'), { recursive: true });
    const brokenLink = join(holder, '.claude', 'todoist.json');
    symlinkSync(join(dir, 'does-not-exist.json'), brokenLink);

    logSpy.mockClear();
    await run('migrate', 'todoist-json', brokenLink, valid, '--workspace', 'acme', '--json');
    expect(process.exitCode).toBe(0);
    expect(soleJson()).toMatchObject({
      ok: true,
      data: {
        counts: { convert: 1, invalid: 1 },
        items: [
          { status: 'invalid', source: brokenLink },
          { status: 'convert', target: join(valid, '.taskoid.json') },
        ],
      },
    });

    const cloneA = join(dir, 'dup-win-a');
    const cloneB = join(dir, 'dup-win-b');
    mkdirSync(cloneA);
    mkdirSync(cloneB);
    execFileSync('git', ['init', '-q'], { cwd: cloneA, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/org/dup-win.git'], { cwd: cloneA, stdio: 'ignore' });
    execFileSync('git', ['init', '-q'], { cwd: cloneB, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/org/dup-win.git'], { cwd: cloneB, stdio: 'ignore' });
    todoistFile(cloneA, { projectId: 'a' });
    todoistFile(cloneB, { projectId: 'a' });
    todoistFile(join(cloneB, 'sub'), { projectId: 'b' });

    logSpy.mockClear();
    await run('migrate', 'todoist-json', cloneA, cloneB, '--workspace', 'acme');
    expect(logSpy).toHaveBeenLastCalledWith([
      `convert\tdry-run\t${join(cloneA, '.claude', 'todoist.json')} -> ${join(cloneA, '.taskoid.json')}`,
      '  warning(project-id-kept) $.projectId: No project map given; the Todoist project id a was kept as is',
      `duplicate\tdry-run\t${join(cloneB, '.claude', 'todoist.json')} -> ${join(cloneB, '.taskoid.json')}`,
      '  warning(project-id-kept) $.projectId: No project map given; the Todoist project id a was kept as is',
      `  same mapping as ${join(cloneA, '.claude', 'todoist.json')} (another clone of the same repository)`,
      `conflict\tskipped\t${join(cloneB, 'sub', '.claude', 'todoist.json')} -> ${join(cloneB, '.taskoid.json')}`,
      '  warning(project-id-kept) $.projectId: No project map given; the Todoist project id b was kept as is',
      `  differs from ${join(cloneB, '.claude', 'todoist.json')}, which wins`,
      'dry run: convert 1, duplicate 1, conflict 1, invalid 0, written 0, unchanged 0, targetExists 0',
    ].join('\n'));

    const regularFile = join(dir, 'plain-file');
    writeFileSync(regularFile, 'hello\n');
    const enotdirChild = join(regularFile, 'child');
    logSpy.mockClear();
    await run('migrate', 'todoist-json', enotdirChild, valid, '--workspace', 'acme', '--json');
    expect(process.exitCode).toBe(0);
    expect(soleJson()).toMatchObject({
      ok: true,
      data: {
        counts: { convert: 1, invalid: 1 },
        items: [
          { status: 'invalid', write: 'skipped', source: enotdirChild },
          { status: 'convert', target: join(valid, '.taskoid.json') },
        ],
      },
    });

    const unreadableDir = join(dir, 'execute-only-dir');
    mkdirSync(unreadableDir);
    chmodSync(unreadableDir, 0o111);
    try {
      logSpy.mockClear();
      await run('migrate', 'todoist-json', unreadableDir, valid, '--workspace', 'acme', '--json');
    } finally {
      chmodSync(unreadableDir, 0o755);
    }
    expect(process.exitCode).toBe(0);
    expect(soleJson()).toMatchObject({
      ok: true,
      data: {
        counts: { convert: 1, invalid: 1 },
        items: [
          { status: 'convert', target: join(valid, '.taskoid.json') },
          { status: 'invalid', write: 'skipped', source: unreadableDir, error: { message: 'Directory is not readable' } },
        ],
      },
    });
  });
});

describe('taskoid import todoist', () => {
  const fixture = fileURLToPath(new URL('../../domain/src/todoist-import-fixture.json', import.meta.url));

  it('defaults to an offline preview from a fixture that skips shared projects and emits one JSON envelope', async () => {
    await run('import', 'todoist', '--fixture', fixture, '--json');
    expect(soleJson()).toMatchObject({ ok: true, data: { dryRun: true, counts: { projects: 4 }, skippedSharedProjects: expect.arrayContaining([{ id: 'together', name: '👬 Together' }]), blockingIssues: [] } });
    logSpy.mockClear();
    await run('import', 'todoist', '--fixture', fixture, '--include-shared', '--json');
    expect(soleJson()).toMatchObject({ ok: true, data: { dryRun: true, counts: { projects: 7, tasks: 12, workLogs: 6 }, skippedSharedProjects: [], blockingIssues: [] } });
    expect(h.api.workspace).not.toHaveBeenCalled();
    expect(h.api.projectCreate).not.toHaveBeenCalled();
    expect(h.saved).toEqual([]);
  });

  it.each([true, false])('makes global --dry-run win over --commit (global first: %s)', async (globalFirst) => {
    const args = ['import', 'todoist', '--commit', '--fixture', fixture, '--propose-epics', '--include-shared', '--json'];
    await run(...(globalFirst ? ['--dry-run', ...args] : [...args, '--dry-run']));
    expect(soleJson()).toMatchObject({ ok: true, data: { dryRun: true, epicProposals: expect.arrayContaining([expect.objectContaining({ name: 'Make release tests repeatable' })]) } });
    expect(h.api.workspace).not.toHaveBeenCalled();
    expect(h.api.projectCreate).not.toHaveBeenCalled();
    expect(h.api.commitEpicBatch).not.toHaveBeenCalled();
  });

  it('commits --propose-epics as one batch under a deterministic key, stores its revert audit ID and skips it on retry', async () => {
    const plan = planTodoistImport(todoistSnapshotSchema.parse(JSON.parse(readFileSync(fixture, 'utf8'))), {}, { proposeEpics: true, includeShared: true });
    let n = 0;
    const publicId = (prefix: 'prj' | 'tsk' | 'wl' | 'epc' | 'aud' | 'wsp') => String(encodePublicId(prefix, `018f1234-5678-7000-8000-${String(++n).padStart(12, '0')}`));
    const imported = Object.fromEntries(plan.operations.map(({ key, type }) => [key, publicId(type === 'projects' ? 'prj' : type === 'workLogs' ? 'wl' : 'tsk')]));
    const revertAuditId = publicId('aud');
    h.api.workspace.mockResolvedValue(ok({ id: publicId('wsp'), name: 'Test', locale: 'en', timezone: 'UTC', weekStart: 1, slug: 'test', createdAt: '2026-12-07T00:00:00.000Z' }));
    h.api.listEpics.mockResolvedValue(ok({ items: [], nextCursor: null }));
    h.api.getTask.mockResolvedValue(ok({ task: { epicId: null } }));
    h.api.commitEpicBatch.mockImplementation(async (input: unknown) => {
      const proposals = z.object({ proposals: z.array(z.object({ key: z.string() })) }).parse(input).proposals;
      return ok({ epics: [], epicIds: Object.fromEntries(proposals.map(({ key }, i) => [key, String(encodePublicId('epc', `018f1234-5678-7000-8000-${String(900 + i).padStart(12, '0')}`))])), revertAuditId });
    });
    const batchKeys: string[] = [];
    for (const attempt of [1, 2]) {
      let markers: Record<string, string> = { ...imported };
      h.importReceipts = { read: () => ({ workspaceId: null, markers: { ...markers }, pending: {}, pendingBatches: {}, fields: {}, updates: {}, completed: {}, commentTasks: {} }), save: (data) => { markers = { ...data.markers }; }, exclusive: (work) => work() };
      h.clientOptions = [];
      logSpy.mockClear();
      await run('import', 'todoist', '--commit', '--fixture', fixture, '--propose-epics', '--include-shared', '--json');
      expect(soleJson()).toMatchObject({ ok: true, data: { dryRun: false, revertAuditId } });
      expect(h.api.commitEpicBatch).toHaveBeenCalledTimes(attempt);
      const key = h.clientOptions.map((options) => options.headers?.()['Idempotency-Key'] ?? '').find((value) => value.startsWith('todoist:v1:epic-batch:'));
      if (key === undefined) throw new Error('Missing epic batch key');
      batchKeys.push(key);
      expect(markers[key]).toBe(revertAuditId);
      expect(h.api.commitEpicBatch.mock.calls.at(-1)?.[0]).toMatchObject({ proposals: expect.arrayContaining([expect.objectContaining({
        name: 'Make release tests repeatable', rootTaskIds: [imported['todoist:v1:task:root']],
      })]) });
      logSpy.mockClear();
      await run('import', 'todoist', '--commit', '--fixture', fixture, '--propose-epics', '--include-shared', '--json');
      expect(soleJson()).toMatchObject({ ok: true, data: { epicProposals: [] } });
      expect(h.api.commitEpicBatch).toHaveBeenCalledTimes(attempt);
    }
    expect(batchKeys[1]).toBe(batchKeys[0]);
    expect(h.api.projectCreate).not.toHaveBeenCalled();
  });

  it.each([[], ['--fixture', fixture, '--token-file', 'unused'], ['--fixture', fixture, '--limit-concurrency', '17']])('rejects invalid source or concurrency flags: %j', async (...args) => {
    await run('import', 'todoist', ...args, '--json');
    expect(process.exitCode).toBe(2);
    expect(soleJson()).toMatchObject({ code: 'validation' });
    expect(h.apiOptions).toBeNull();
  });
});

describe('mcp command', () => {
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin');
  const replySchema = z.object({
    id: z.unknown().optional(),
    result: z.record(z.string(), z.unknown()).optional(),
    error: z.object({ code: z.number() }).optional(),
  });
  let written: string[];

  const serve = async (...messages: unknown[]) => {
    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: Readable.from([`${messages.map((message) => JSON.stringify(message)).join('\n')}\n`]),
    });
    await run('mcp');
    return written.join('').split('\n').filter((line) => line !== '').map((line) => replySchema.parse(JSON.parse(line)));
  };

  beforeEach(() => {
    written = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    if (stdinDescriptor) Object.defineProperty(process, 'stdin', stdinDescriptor);
  });

  it('answers initialize and tools/list on stdout without building a client', async () => {
    const replies = await serve(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    );
    expect(replies).toHaveLength(2);
    expect(replies.find((reply) => reply.id === 1)?.result).toMatchObject({ protocolVersion: '2025-11-25', serverInfo: { name: 'taskoid', version: pkg.version } });
    expect(replies.find((reply) => reply.id === 2)?.result?.['tools']).toHaveLength(13);
    expect(logSpy).not.toHaveBeenCalled();
    expect(h.apiOptions).toBeNull();
  });

  it('calls the API with the stored profile and the mcp source header', async () => {
    h.config = singleProfile('http://localhost:46317', 'tok-1', 'acme');
    h.api.listTasks.mockResolvedValue(ok({ items: [{ id: 'tsk_1', title: 'Fix the pump' }, { id: 'tsk_2', title: 'Wash' }], nextCursor: null }));
    const [reply] = await serve({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'find_tasks', arguments: { query: 'pump' } } });
    expect(reply?.result).toMatchObject({ structuredContent: { ok: true, data: { items: [{ id: 'tsk_1', untrustedTitle: 'Fix the pump' }] } } });
    expect(h.apiOptions?.baseUrl).toBe('http://localhost:46317');
    expect(h.apiOptions?.headers?.()).toMatchObject({ 'Taskoid-Source': 'mcp', authorization: 'Bearer tok-1', 'x-tenant': 'acme' });
  });

  it('turns an unreadable config into an isError tool result and keeps serving', async () => {
    h.loadError = new Error('taskoid: invalid ~/.config/taskoid/config.json: malformed JSON');
    const replies = await serve(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
    );
    expect(replies.find((reply) => reply.id === 1)?.result).toMatchObject({ isError: true, structuredContent: { ok: false, error: { code: 'validation' } } });
    expect(replies.find((reply) => reply.id === 2)?.result).toEqual({});
    expect(logSpy).not.toHaveBeenCalled();
  });
});
