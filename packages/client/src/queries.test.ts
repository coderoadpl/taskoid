import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { PAGE_LIMIT_MAX, taskToWire, taskListItem, projectListItemToWire, projectToWire } from '@taskoid/contract';
import { MutationObserver, QueryClient } from '@tanstack/query-core';
import { describe, expect, it } from 'vitest';

import { err, internal, notFound, ok, type AppError } from '@taskoid/domain';
import { buildOpenApiDocument, toProblem } from '@taskoid/contract';

import type { AuthClientPort } from './auth-port.js';
import { ApiError, type ApiClient } from './http.js';
import {
  oauthGrantsInvalidates,
  oauthGrantsQuery,
  oauthGrantsScopes,
  revokeOAuthGrantMutation,
  archiveProjectMutation,
  createProjectMutation,
  deleteProjectMutation,
  overviewInvalidates,
  overviewQuery,
  overviewScopes,
  portfolioInvalidates,
  portfolioQuery,
  portfolioScopes,
  projectWriteInvalidates,
  projectsInvalidates,
  taskWorkLogsQuery,
  unarchiveProjectMutation,
  updateProjectMutation,
  workLogsInvalidates,
  workLogsQuery,
  workLogsScopes,
  addCardMutation,
  addTodoInvalidates,
  addTodoMutation,
  cardsInvalidates,
  cardsQuery,
  cardsScopes,
  changePasswordMutation,
  createTenantMutation,
  ensureMemberInvalidates,
  ensureMemberMutation,
  membersQuery,
  membersScopes,
  meQuery,
  meScopes,
  moveCardMutation,
  passkeysQuery,
  registerPasskeyMutation,
  removePasskeyMutation,
  requestPasswordResetMutation,
  resetPasswordMutation,
  signInMutation,
  signInPasskeyMutation,
  signInUpstreamMutation,
  signOutMutation,
  signUpMutation,
  tenantsQuery,
  tenantsScopes,
  todosQuery,
  todosScopes,
  tasksScopes,
  tasksQuery,
  projectCountsInvalidates,
  projectsQuery,
  addTaskMutation,
  addTaskInvalidates,
} from './queries.js';

const todo = {
  id: 'todo-1',
  tenantId: 't-acme',
  title: 'Ship it',
  createdBy: 'u1',
  createdAt: '2026-07-03T00:00:00.000Z',
};

const card = {
  id: 'card-1',
  tenantId: 't-acme',
  title: 'Card one',
  board: 'personal' as const,
  column: 'todo',
  position: 0,
  visited: ['todo'],
  createdAt: '2026-07-03T00:00:00.000Z',
};

const tenant = { id: 't-acme', slug: 'acme', name: 'Acme Inc' };

const member = {
  id: 'member-1',
  tenantId: 't-acme',
  userId: null,
  email: 'alice@example.com',
  displayName: 'Alice',
  tags: ['vip'],
  marketingConsents: [],
  externalCustomerIds: [],
  createdAt: '2026-07-03T00:00:00.000Z',
  lastSeenAt: null,
};

const happyApi: ApiClient = {
  updateTask: async () => clientError(internal('unused')),
  completeTask: async () => clientError(internal('unused')),
  cancelTask: async () => clientError(internal('unused')),
  reopenTask: async () => clientError(internal('unused')),
  listEpics: async () => clientError(internal('unused')), getEpic: async () => clientError(internal('unused')), createEpic: async () => clientError(internal('unused')), commitEpicBatch: async () => clientError(internal('unused')), importAuditEvents: async () => clientError(internal('unused')), updateEpic: async () => clientError(internal('unused')), deleteEpic: async () => clientError(internal('unused')),
  startEpic: async () => clientError(internal('unused')), completeEpic: async () => clientError(internal('unused')), cancelEpic: async () => clientError(internal('unused')), reopenEpic: async () => clientError(internal('unused')), restoreEpic: async () => clientError(internal('unused')),
  listComments: async () => clientError(internal('unused')), addComment: async () => clientError(internal('unused')), editComment: async () => clientError(internal('unused')), deleteComment: async () => clientError(internal('unused')), restoreComment: async () => clientError(internal('unused')),
  listTaskRelations: async () => clientError(internal('unused')), addTaskRelation: async () => clientError(internal('unused')), deleteTaskRelation: async () => clientError(internal('unused')),
  listWorkLogs: async () => clientError(internal('unused')), getWorkLog: async () => clientError(internal('unused')), upsertWorkLog: async () => clientError(internal('unused')), updateWorkLog: async () => clientError(internal('unused')),
  linkWorkLogTask: async () => clientError(internal('unused')), addWorkLogEvent: async () => clientError(internal('unused')), routeWorkLog: async () => clientError(internal('unused')), linkWorkLogThread: async () => clientError(internal('unused')),
  listT3HostMappings: async () => clientError(internal('unused')), mapT3Host: async () => clientError(internal('unused')), unmapT3Host: async () => clientError(internal('unused')),
  listTokens: async () => clientError(internal('unused')), createToken: async () => clientError(internal('unused')), selfIssueToken: async () => clientError(internal('unused')), rotateToken: async () => clientError(internal('unused')), revokeToken: async () => clientError(internal('unused')),
  listOAuthGrants: async () => clientError(internal('unused')), revokeOAuthGrant: async () => clientError(internal('unused')),
  getTask: async () => clientError(internal('unused')), listLabels: async () => clientError(internal('unused')), getLabel: async () => clientError(internal('unused')), addLabel: async () => clientError(internal('unused')), updateLabel: async () => clientError(internal('unused')), deleteLabel: async () => clientError(internal('unused')),
  projects: async () => clientError(internal('unused')),
  projectGet: async () => clientError(internal('unused')),
  projectCreate: async () => clientError(internal('unused')),
  projectUpdate: async () => clientError(internal('unused')),
  projectDelete: async () => clientError(internal('unused')),
  projectArchive: async () => clientError(internal('unused')),
  projectUnarchive: async () => clientError(internal('unused')),
  projectRestore: async () => clientError(internal('unused')), restoreLabel: async () => clientError(internal('unused')), deleteTask: async () => clientError(internal('unused')), restoreTask: async () => clientError(internal('unused')), bulkTasks: async () => clientError(internal('unused')), quickAddTask: async () => clientError(internal('unused')), listTrash: async () => clientError(internal('unused')), revertAudit: async () => clientError(internal('unused')),
  statuses: async () => clientError(internal('unused')),
  statusGet: async () => clientError(internal('unused')),
  statusCreate: async () => clientError(internal('unused')),
  statusUpdate: async () => clientError(internal('unused')),
  statusDelete: async () => clientError(internal('unused')),
  sections: async () => clientError(internal('unused')),
  sectionGet: async () => clientError(internal('unused')),
  sectionCreate: async () => clientError(internal('unused')),
  sectionUpdate: async () => clientError(internal('unused')),
  sectionDelete: async () => clientError(internal('unused')),
  sectionArchive: async () => clientError(internal('unused')),
  currentMe: async () => clientError(internal('unused')),
  workspace: async () => clientError(internal('unused')),
  updateWorkspace: async () => clientError(internal('unused')),
  listAudit: async () => ok({ items: [], nextCursor: null }),
  portfolio: async () => clientError(internal('unused')),
  overview: async () => clientError(internal('unused')),
  agentFeed: async () => clientError(internal('unused')),
  listChanges: async () => ok({ items: [], nextSeq: '0', hasMore: false }),
  getSyncSnapshot: async () => clientError(internal('unused')),
  openapi: async () => ok(buildOpenApiDocument('0.1.0')),
  health: async () => ok({ status: 'ok', version: '0.1.0', sha: 'test-sha', database: 'up' }),
  healthLive: async () => ok({ status: 'ok', version: '0.1.0', sha: 'test-sha' }),
  healthReady: async () => ok({ status: 'ok', version: '0.1.0', sha: 'test-sha', database: 'up' }),
  config: async () => ok({ googleEnabled: false, emailEnabled: true, signIn: { policy: 'open', together: false } }),
  me: async () => ok({ userId: 'u1', email: 'demo@example.com', name: 'Demo', emailVerified: true, tenant: null }),
  listTenants: async () => ok({ tenants: [{ tenant, staffRole: 'owner' }], canCreateTenant: true }),
  createTenant: async (input) => ok({ tenant: { id: 't-new', slug: input.slug, name: input.name } }),
  listTodos: async () => ok({ todos: [todo] }),
  listTasks: async () => ok({ items: [taskListItem(taskFixture())], nextCursor: null }),
  addTask: async (input) => ok({ task: taskToWire(taskFixture({ title: input.title })) }),
  createTask: async () => clientError(internal('unused')),
  addTodo: async (input) => ok({ todo: { ...todo, title: input.title } }),
  listCards: async () => ok({ cards: [card] }),
  addCard: async (input) => ok({ card: { ...card, title: input.title, column: input.column } }),
  moveCard: async (input) => ok({ card: { ...card, column: input.toColumn, position: input.toIndex } }),
  listMembers: async () => ok({ members: [member] }),
  ensureMember: async (input) => ok({ member: { ...member, email: input.email }, created: true }),
  updateMember: async (input) => ok({ member: { ...member, id: input.id } }),
  removeMember: async (input) => ok({ memberId: input.id, deleted: { members: 1 } }),
  exportMember: async (id) => ok({ exportedAt: '2026-07-10T00:00:00.000Z', tenantId: 't-acme', member: { ...member, id } }),
  listStaff: async () => ok({ staff: [{ id: 'g-1', userId: 'u1', email: 'demo@example.com', name: 'Demo', role: 'owner' }] }),
  grantStaff: async (input) => ok({ staff: { id: 'g-new', userId: 'u-new', email: input.email, name: 'New', role: 'admin' }, granted: true }),
  revokeStaff: async (input) => ok({ userId: input.userId ?? 'u-x', revoked: 1 }),
  listDomains: async () =>
    ok({
      domains: [{ id: 'd-1', tenantId: 't-acme', domain: 'shop.acme.com', kind: 'custom', verified: true }],
      target: { cname: 'apps.example.com', ip: null },
    }),
  addDomain: async (input) =>
    ok({ domain: { id: 'd-new', tenantId: 't-acme', domain: input.domain, kind: 'custom', verified: false } }),
  checkDomain: async (input) =>
    ok({
      domain: { id: 'd-1', tenantId: 't-acme', domain: input.domain, kind: 'custom', verified: true },
      check: { resolved: true, detail: 'ok' },
    }),
  removeDomain: async (input) => ok({ domain: input.domain, removed: 1 }),
  publicTenantDiscovery: async (slug) => ok({ slug, contentVersion: 'v1' }),
  publicTenantProfile: async (slug) => ok({ slug, displayName: 'Acme Inc', contentVersion: 'v1' }),
};

const clientError = (error: AppError) => err({ ...error, ...toProblem(error, { instance: '/api/test', requestId: 'test-request' }) });

const sadApi: ApiClient = {
  updateTask: async () => clientError(internal('unused')),
  completeTask: async () => clientError(internal('unused')),
  cancelTask: async () => clientError(internal('unused')),
  reopenTask: async () => clientError(internal('unused')),
  listEpics: async () => clientError(internal('unused')), getEpic: async () => clientError(internal('unused')), createEpic: async () => clientError(internal('unused')), commitEpicBatch: async () => clientError(internal('unused')), importAuditEvents: async () => clientError(internal('unused')), updateEpic: async () => clientError(internal('unused')), deleteEpic: async () => clientError(internal('unused')),
  startEpic: async () => clientError(internal('unused')), completeEpic: async () => clientError(internal('unused')), cancelEpic: async () => clientError(internal('unused')), reopenEpic: async () => clientError(internal('unused')), restoreEpic: async () => clientError(internal('unused')),
  listComments: async () => clientError(internal('unused')), addComment: async () => clientError(internal('unused')), editComment: async () => clientError(internal('unused')), deleteComment: async () => clientError(internal('unused')), restoreComment: async () => clientError(internal('unused')),
  listTaskRelations: async () => clientError(internal('unused')), addTaskRelation: async () => clientError(internal('unused')), deleteTaskRelation: async () => clientError(internal('unused')),
  listWorkLogs: async () => clientError(internal('unused')), getWorkLog: async () => clientError(internal('unused')), upsertWorkLog: async () => clientError(internal('unused')), updateWorkLog: async () => clientError(internal('unused')),
  linkWorkLogTask: async () => clientError(internal('unused')), addWorkLogEvent: async () => clientError(internal('unused')), routeWorkLog: async () => clientError(internal('unused')), linkWorkLogThread: async () => clientError(internal('unused')),
  listT3HostMappings: async () => clientError(internal('unused')), mapT3Host: async () => clientError(internal('unused')), unmapT3Host: async () => clientError(internal('unused')),
  listTokens: async () => clientError(internal('unused')), createToken: async () => clientError(internal('unused')), selfIssueToken: async () => clientError(internal('unused')), rotateToken: async () => clientError(internal('unused')), revokeToken: async () => clientError(internal('unused')),
  listOAuthGrants: async () => clientError(internal('unused')), revokeOAuthGrant: async () => clientError(internal('unused')),
  getTask: async () => clientError(internal('unused')), listLabels: async () => clientError(internal('unused')), getLabel: async () => clientError(internal('unused')), addLabel: async () => clientError(internal('unused')), updateLabel: async () => clientError(internal('unused')), deleteLabel: async () => clientError(internal('unused')),
  projects: async () => clientError(internal('unused')),
  projectGet: async () => clientError(internal('unused')),
  projectCreate: async () => clientError(internal('unused')),
  projectUpdate: async () => clientError(internal('unused')),
  projectDelete: async () => clientError(internal('unused')),
  projectArchive: async () => clientError(internal('unused')),
  projectUnarchive: async () => clientError(internal('unused')),
  projectRestore: async () => clientError(internal('unused')), restoreLabel: async () => clientError(internal('unused')), deleteTask: async () => clientError(internal('unused')), restoreTask: async () => clientError(internal('unused')), bulkTasks: async () => clientError(internal('unused')), quickAddTask: async () => clientError(internal('unused')), listTrash: async () => clientError(internal('unused')), revertAudit: async () => clientError(internal('unused')),
  statuses: async () => clientError(internal('unused')),
  statusGet: async () => clientError(internal('unused')),
  statusCreate: async () => clientError(internal('unused')),
  statusUpdate: async () => clientError(internal('unused')),
  statusDelete: async () => clientError(internal('unused')),
  sections: async () => clientError(internal('unused')),
  sectionGet: async () => clientError(internal('unused')),
  sectionCreate: async () => clientError(internal('unused')),
  sectionUpdate: async () => clientError(internal('unused')),
  sectionDelete: async () => clientError(internal('unused')),
  sectionArchive: async () => clientError(internal('unused')),
  currentMe: async () => clientError(internal('unused')),
  workspace: async () => clientError(internal('unused')),
  updateWorkspace: async () => clientError(internal('unused')),
  listAudit: async () => clientError(internal('boom')),
  portfolio: async () => clientError(internal('unused')),
  overview: async () => clientError(internal('unused')),
  agentFeed: async () => clientError(internal('unused')),
  listChanges: async () => clientError(internal('boom')),
  getSyncSnapshot: async () => clientError(internal('boom')),
  openapi: async () => clientError(internal('boom')),
  health: async () => clientError(internal('boom')),
  healthLive: async () => clientError(internal('boom')),
  healthReady: async () => clientError({ code: 'unavailable', message: 'db down' }),
  me: async () => clientError({ code: 'unauthorized', message: 'Login required' }),
  listTenants: async () => clientError(internal('boom')),
  createTenant: async () => clientError({ code: 'conflict', message: 'Already exists' }),
  config: async () => clientError(internal('boom')),
  listTodos: async () => clientError(internal('boom')),
  listTasks: async () => clientError(internal('boom')),
  addTask: async () => clientError(internal('boom')),
  createTask: async () => clientError(internal('unused')),
  addTodo: async () => clientError(internal('boom')),
  listCards: async () => clientError(internal('boom')),
  addCard: async () => clientError(internal('boom')),
  moveCard: async () => clientError(internal('boom')),
  listMembers: async () => clientError(internal('boom')),
  ensureMember: async () => clientError(internal('boom')),
  updateMember: async () => clientError(internal('boom')),
  removeMember: async () => clientError(internal('boom')),
  exportMember: async () => clientError(internal('boom')),
  listStaff: async () => clientError(internal('boom')),
  grantStaff: async () => clientError(internal('boom')),
  revokeStaff: async () => clientError(internal('boom')),
  listDomains: async () => clientError(internal('boom')),
  addDomain: async () => clientError(internal('boom')),
  checkDomain: async () => clientError(internal('boom')),
  removeDomain: async () => clientError(internal('boom')),
  publicTenantDiscovery: async () => clientError(internal('boom')),
  publicTenantProfile: async () => clientError(internal('boom')),
};

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('task descriptors', () => {
  it('uses task-only cache keys and invalidation', () => {
    expect(tasksScopes.all()).toEqual(['tasks']);
    expect(tasksQuery(happyApi).queryKey).toEqual(['tasks', 'list', null]);
    expect(tasksQuery(happyApi, 'c1').queryKey).toEqual(['tasks', 'list', 'c1']);
    expect(addTaskMutation(happyApi).mutationKey).toEqual(['tasks', 'create']);
    expect(addTaskInvalidates()).toEqual([{ queryKey: ['tasks', 'list'] }, { queryKey: ['overview'] }, { queryKey: ['portfolio'] }]);
  });

  it('unwraps task reads and writes, and propagates errors', async () => {
    const client = newClient();
    expect(await client.fetchQuery(tasksQuery(happyApi))).toEqual({ items: [taskListItem(taskFixture())], nextCursor: null });
    expect(await new MutationObserver(client, addTaskMutation(happyApi)).mutate({ title: 'New task' })).toEqual({ task: taskToWire(taskFixture({ title: 'New task' })) });
    await expect(client.fetchQuery(tasksQuery(sadApi))).rejects.toBeInstanceOf(ApiError);
    const seen: unknown[] = [];
    const spyApi: ApiClient = {
      ...happyApi,
      listTasks: (query, signal) => {
        seen.push(query);
        return happyApi.listTasks(query, signal);
      },
    };
    await client.fetchQuery(tasksQuery(spyApi));
    await client.fetchQuery(tasksQuery(spyApi, 'c1'));
    const projectId = taskListItem(taskFixture()).projectId;
    await client.fetchQuery(tasksQuery(spyApi, undefined, { projectId }));
    expect(seen).toEqual([{}, { cursor: 'c1' }, { projectId }]);
    await expect(new MutationObserver(client, addTaskMutation(sadApi)).mutate({ title: 'Denied' })).rejects.toBeInstanceOf(ApiError);
    client.clear();
  });
});

describe('project sidebar counts', () => {
  it('reads counts from project pages without requesting any task pages', async () => {
    const client = newClient();
    const item = projectListItemToWire({
      id: taskFixture().projectId, tenantId: 't-acme', parentId: null, key: 'INB', name: 'Inbox',
      description: '', color: 'gray', icon: null, sensitivity: 'normal', estimateScheme: 'count',
      isInbox: true, archivedAt: null, deletedAt: null, createdAt: todo.createdAt, updatedAt: todo.createdAt,
      version: 1, openTaskCount: 2,
    });
    const seen: unknown[] = [];
    const api: ApiClient = {
      ...happyApi,
      listTasks: async () => { throw new Error('Sidebar must not fetch task pages'); },
      projects: async (filter) => {
        seen.push(filter);
        return filter?.cursor === undefined
          ? ok({ items: [item], nextCursor: 'next' })
          : ok({ items: [], nextCursor: null });
      },
    };
    const query = projectsQuery(api);
    expect(await client.fetchQuery(query)).toEqual({ items: [item], nextCursor: null });
    expect(seen).toEqual([
      { cursor: undefined, limit: PAGE_LIMIT_MAX, includeOpenTaskCount: 'true' },
      { cursor: 'next', limit: PAGE_LIMIT_MAX, includeOpenTaskCount: 'true' },
    ]);
    for (const filter of addTaskInvalidates()) await client.invalidateQueries(filter);
    expect(client.getQueryState(query.queryKey)?.isInvalidated).toBe(false);
    await client.invalidateQueries(projectCountsInvalidates());
    expect(client.getQueryState(query.queryKey)?.isInvalidated).toBe(true);
    client.clear();
  });
});

describe('OAuth grant descriptors', () => {
  const grant = {
    id: '00000000-0000-4000-8000-00000000a001', clientId: 'taskoid-cli', clientName: 'Taskoid CLI', scopes: ['tasks:read' as const],
    resource: 'api' as const, status: 'revoked' as const, createdAt: '2026-12-01T00:00:00.000Z', lastUsedAt: null,
    expiresAt: '2027-03-01T00:00:00.000Z', revokedAt: '2026-12-19T10:00:00.000Z',
  };

  it('reads a dormant OAuth server as null and keeps other failures', async () => {
    const dormant = { ...sadApi, listOAuthGrants: async () => clientError(notFound()) };
    await expect(newClient().fetchQuery(oauthGrantsQuery(dormant))).resolves.toBeNull();
    await expect(newClient().fetchQuery(oauthGrantsQuery({ ...sadApi, listOAuthGrants: async () => ok({ items: [grant] }) })))
      .resolves.toEqual({ items: [grant] });
    await expect(newClient().fetchQuery(oauthGrantsQuery(sadApi))).rejects.toBeInstanceOf(ApiError);
  });

  it('revokes through the grant id and invalidates the grant list', async () => {
    const revoked: string[] = [];
    const api = { ...sadApi, revokeOAuthGrant: async (id: string) => { revoked.push(id); return ok({ grant }); } };
    await expect(new MutationObserver(newClient(), revokeOAuthGrantMutation(api)).mutate(grant.id)).resolves.toEqual({ grant });
    expect(revoked).toEqual([grant.id]);
    expect(oauthGrantsInvalidates()).toEqual({ queryKey: oauthGrantsScopes.lists() });
  });
});

describe('query descriptors', () => {
  it('carry the resource scope as their query key', () => {
    expect(meQuery(happyApi).queryKey).toEqual(meScopes.all());
    expect(tenantsQuery(happyApi).queryKey).toEqual(tenantsScopes.all());
    expect(todosQuery(happyApi).queryKey).toEqual(todosScopes.lists());
    expect(cardsQuery(happyApi).queryKey).toEqual(cardsScopes.list('personal'));
    expect(membersQuery(happyApi).queryKey).toEqual(membersScopes.lists());
  });

  it('unwrap the Result value through the queryFn on success', async () => {
    const client = newClient();

    await expect(client.fetchQuery(meQuery(happyApi))).resolves.toEqual({
      userId: 'u1',
      email: 'demo@example.com',
      name: 'Demo',
      emailVerified: true,
      tenant: null,
    });
    await expect(client.fetchQuery(tenantsQuery(happyApi))).resolves.toEqual({
      tenants: [{ tenant, staffRole: 'owner' }],
      canCreateTenant: true,
    });
    await expect(client.fetchQuery(todosQuery(happyApi))).resolves.toEqual({ todos: [todo] });
    await expect(client.fetchQuery(cardsQuery(happyApi))).resolves.toEqual({ cards: [card] });
    await expect(client.fetchQuery(membersQuery(happyApi))).resolves.toEqual({ members: [member] });
  });

  it('throw an ApiError carrying the AppError when the call fails', async () => {
    const client = newClient();

    await expect(client.fetchQuery(meQuery(sadApi))).rejects.toBeInstanceOf(ApiError);
    await expect(client.fetchQuery(meQuery(sadApi))).rejects.toMatchObject({
      appError: { code: 'unauthorized' },
    });
  });
});

describe('mutation descriptors', () => {
  it('carry a create-suffixed mutation key', () => {
    expect(createTenantMutation(happyApi).mutationKey).toEqual([...tenantsScopes.all(), 'create']);
    expect(addTodoMutation(happyApi).mutationKey).toEqual([...todosScopes.all(), 'create']);
    expect(addCardMutation(happyApi).mutationKey).toEqual([...cardsScopes.all(), 'create']);
    expect(moveCardMutation(happyApi).mutationKey).toEqual([...cardsScopes.all(), 'move']);
    expect(ensureMemberMutation(happyApi).mutationKey).toEqual([...membersScopes.all(), 'ensure']);
    expect(ensureMemberInvalidates()).toEqual({ queryKey: membersScopes.lists() });
  });

  it('unwrap the write Result through the mutationFn on success', async () => {
    const client = newClient();

    await expect(
      new MutationObserver(client, createTenantMutation(happyApi)).mutate({ slug: 'new-co', name: 'New Co' }),
    ).resolves.toEqual({ tenant: { id: 't-new', slug: 'new-co', name: 'New Co' } });

    await expect(
      new MutationObserver(client, addTodoMutation(happyApi)).mutate({ title: 'Ship it' }),
    ).resolves.toEqual({ todo: { ...todo, title: 'Ship it' } });

    await expect(
      new MutationObserver(client, addCardMutation(happyApi)).mutate({ title: 'New card', column: 'doing' }),
    ).resolves.toEqual({ card: { ...card, title: 'New card', column: 'doing' } });

    await expect(
      new MutationObserver(client, moveCardMutation(happyApi)).mutate({ cardId: 'card-1', toColumn: 'done', toIndex: 2 }),
    ).resolves.toEqual({ card: { ...card, column: 'done', position: 2 } });

    await expect(
      new MutationObserver(client, ensureMemberMutation(happyApi)).mutate({ email: 'bob@example.com' }),
    ).resolves.toEqual({ member: { ...member, email: 'bob@example.com' }, created: true });
  });

  it('throw an ApiError from the mutationFn when the call fails', async () => {
    const client = newClient();

    await expect(
      new MutationObserver(client, createTenantMutation(sadApi)).mutate({ slug: 'acme', name: 'Dup' }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('invalidates the todo lists after a successful add', () => {
    expect(addTodoInvalidates()).toEqual({ queryKey: todosScopes.lists() });
  });

  it('invalidates the card lists after a successful add or move', () => {
    expect(cardsInvalidates()).toEqual({ queryKey: cardsScopes.lists() });
  });
});

const fakeAuth = (): AuthClientPort => ({
  signUp: async () => ok({ token: 'signed-up', twoFactorRedirect: false }),
  signIn: async () => ok({ token: 'signed-in', twoFactorRedirect: false }),
  signOut: async () => ok(undefined),
  changePassword: async () => ok(undefined),
  requestMagicLink: async () => ok(undefined),
  sendVerificationEmail: async () => ok(undefined),
  requestPasswordReset: async () => ok(undefined),
  resetPassword: async () => ok(undefined),
  signInSocial: async () => ok({ url: 'https://accounts.google.example/authorize' }),
  signInUpstream: async () => ok({ url: 'https://together.example/authorize' }),
  enableTwoFactor: async () => ok({ totpURI: 'otpauth://totp/demo', backupCodes: ['aaaa-bbbb'] }),
  verifyTotp: async () => ok({ token: null, twoFactorRedirect: false }),
  verifyBackupCode: async () => ok({ token: null, twoFactorRedirect: false }),
  disableTwoFactor: async () => ok(undefined),
  registerPasskey: async () => ok(undefined),
  listPasskeys: async () => ok([{ id: 'pk-1', name: 'Laptop', createdAt: '2026-07-03T00:00:00.000Z' }]),
  removePasskey: async () => ok(undefined),
  signInPasskey: async () => ok({ token: null, twoFactorRedirect: false }),
});

describe('auth mutation descriptors', () => {
  it('wrap each auth side effect as a mutation over the port', async () => {
    const client = newClient();
    const auth = fakeAuth();

    await expect(
      new MutationObserver(client, signUpMutation(auth)).mutate({
        name: 'Demo',
        email: 'demo@example.com',
        password: 'demo-taskoid-1234',
      }),
    ).resolves.toEqual({ token: 'signed-up', twoFactorRedirect: false });
    await expect(
      new MutationObserver(client, signInMutation(auth)).mutate({ email: 'demo@example.com', password: 'demo-taskoid-1234' }),
    ).resolves.toEqual({ token: 'signed-in', twoFactorRedirect: false });
    await expect(
      new MutationObserver(client, signOutMutation(auth)).mutate(),
    ).resolves.toBeUndefined();
    await expect(
      new MutationObserver(client, changePasswordMutation(auth)).mutate({
        currentPassword: 'demo-taskoid-1234',
        newPassword: 'changed-pass-1234',
        revokeOtherSessions: true,
      }),
    ).resolves.toBeUndefined();
    await expect(
      new MutationObserver(client, requestPasswordResetMutation(auth)).mutate({
        email: 'demo@example.com',
        redirectTo: 'https://acme.example/reset-password',
      }),
    ).resolves.toBeUndefined();
    await expect(
      new MutationObserver(client, resetPasswordMutation(auth)).mutate({
        token: 'reset-token',
        newPassword: 'rotated-taskoid-1234',
      }),
    ).resolves.toBeUndefined();
    await expect(
      new MutationObserver(client, signInUpstreamMutation(auth)).mutate({ callbackURL: '/app' }),
    ).resolves.toEqual({ url: 'https://together.example/authorize' });
  });

  it('propagate port failures as ApiError', async () => {
    const client = newClient();
    const auth: AuthClientPort = {
      ...fakeAuth(),
      signIn: async () => err({ code: 'unauthorized', message: 'Bad credentials' }),
    };

    await expect(
      new MutationObserver(client, signInMutation(auth)).mutate({ email: 'demo@example.com', password: 'wrong' }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('passkey descriptors', () => {
  it('read the roster through a query and wrap register/remove/sign-in as commands', async () => {
    const client = newClient();
    const auth = fakeAuth();

    await expect(client.fetchQuery(passkeysQuery(auth))).resolves.toEqual([
      { id: 'pk-1', name: 'Laptop', createdAt: '2026-07-03T00:00:00.000Z' },
    ]);
    await expect(
      new MutationObserver(client, registerPasskeyMutation(auth)).mutate({ name: 'Laptop', password: 'password' }),
    ).resolves.toBeUndefined();
    await expect(
      new MutationObserver(client, removePasskeyMutation(auth)).mutate({ id: 'pk-1', password: 'password' }),
    ).resolves.toBeUndefined();
    await expect(
      new MutationObserver(client, signInPasskeyMutation(auth)).mutate(),
    ).resolves.toEqual({ token: null, twoFactorRedirect: false });
  });

  it('propagate a passkey list failure as ApiError', async () => {
    const client = newClient();
    const auth: AuthClientPort = {
      ...fakeAuth(),
      listPasskeys: async () => err(internal('boom')),
    };

    await expect(client.fetchQuery(passkeysQuery(auth))).rejects.toBeInstanceOf(ApiError);
  });
});

const projectWire = projectToWire({
  id: taskFixture().projectId, tenantId: 't-acme', parentId: null, key: 'HOME', name: 'Home',
  description: '', color: 'blue', icon: null, sensitivity: 'normal', estimateScheme: 'count',
  isInbox: false, archivedAt: null, deletedAt: null, createdAt: todo.createdAt, updatedAt: todo.createdAt, version: 1,
});

describe('project write descriptors', () => {
  it('sends each project write to its route and refreshes the project list and both rollups', async () => {
    const client = newClient();
    const calls: unknown[][] = [];
    const api: ApiClient = {
      ...happyApi,
      projectCreate: async (input) => { calls.push(['create', input]); return ok(projectWire); },
      projectUpdate: async (id, input, ifMatch) => { calls.push(['update', id, input, ifMatch]); return ok(projectWire); },
      projectArchive: async (id) => { calls.push(['archive', id]); return ok(projectWire); },
      projectUnarchive: async (id) => { calls.push(['unarchive', id]); return ok(projectWire); },
      projectDelete: async (id) => { calls.push(['delete', id]); return ok(projectWire); },
    };
    expect(await new MutationObserver(client, createProjectMutation(api)).mutate({ key: 'HOME', name: 'Home', parentId: null })).toEqual(projectWire);
    await new MutationObserver(client, updateProjectMutation(api)).mutate({ id: projectWire.id, version: 4, input: { color: 'red' } });
    await new MutationObserver(client, archiveProjectMutation(api)).mutate({ id: projectWire.id });
    await new MutationObserver(client, unarchiveProjectMutation(api)).mutate({ id: projectWire.id });
    await new MutationObserver(client, deleteProjectMutation(api)).mutate({ id: projectWire.id });
    expect(calls).toEqual([
      ['create', { key: 'HOME', name: 'Home', parentId: null }],
      ['update', projectWire.id, { color: 'red' }, '"4"'],
      ['archive', projectWire.id],
      ['unarchive', projectWire.id],
      ['delete', projectWire.id],
    ]);
    expect(createProjectMutation(api).mutationKey).toEqual(['projects', 'create']);
    expect(projectsInvalidates()).toEqual({ queryKey: ['projects'] });
    expect(projectWriteInvalidates()).toEqual([{ queryKey: ['projects'] }, { queryKey: ['overview'] }, { queryKey: ['portfolio'] }]);
    await expect(new MutationObserver(client, deleteProjectMutation(sadApi)).mutate({ id: projectWire.id })).rejects.toBeInstanceOf(ApiError);
    client.clear();
  });
});

describe('overview, portfolio and work log descriptors', () => {
  it('key the rollups by scope and window, and propagate read errors', async () => {
    const client = newClient();
    const window = { from: '2026-10-01', to: '2026-12-31' };
    expect(overviewQuery(happyApi).queryKey).toEqual(overviewScopes.all());
    expect(overviewInvalidates()).toEqual({ queryKey: ['overview'] });
    expect(portfolioScopes.window(window)).toEqual(['portfolio', '2026-10-01', '2026-12-31', null]);
    expect(portfolioQuery(happyApi, { ...window, includeClosed: 'true' }).queryKey).toEqual(['portfolio', '2026-10-01', '2026-12-31', 'true']);
    expect(portfolioInvalidates()).toEqual({ queryKey: ['portfolio'] });
    const seen: unknown[] = [];
    const api: ApiClient = {
      ...happyApi,
      overview: async () => { seen.push('overview'); return clientError(internal('down')); },
      portfolio: async (query) => { seen.push(query); return clientError(internal('down')); },
    };
    await expect(client.fetchQuery(overviewQuery(api))).rejects.toBeInstanceOf(ApiError);
    await expect(client.fetchQuery(portfolioQuery(api, window))).rejects.toBeInstanceOf(ApiError);
    expect(seen).toEqual(['overview', window]);
    client.clear();
  });

  it('reads every work log page of a task under its own task scope', async () => {
    const client = newClient();
    const seen: unknown[] = [];
    const api: ApiClient = {
      ...happyApi,
      listWorkLogs: async (query = {}) => {
        seen.push(query);
        return ok({ items: [], nextCursor: query.cursor === undefined ? 'next' : null });
      },
    };
    const taskId = taskToWire(taskFixture()).id;
    const query = taskWorkLogsQuery(api, taskId);
    expect(query.queryKey).toEqual(['worklogs', 'list', 'task', taskId]);
    expect(await client.fetchQuery(query)).toEqual({ items: [], nextCursor: null });
    expect(seen).toEqual([{ taskId, cursor: undefined, limit: PAGE_LIMIT_MAX }, { taskId, cursor: 'next', limit: PAGE_LIMIT_MAX }]);
    expect(workLogsQuery(api, { projectId: 'p', cursor: 'c' }).queryKey).toEqual(['worklogs', 'list', 'p', null, null, null, null, null, 'c', null]);
    expect(workLogsScopes.lists()).toEqual(['worklogs', 'list']);
    await client.fetchQuery(workLogsQuery(api, {}));
    expect(seen.at(-1)).toEqual({});
    await client.invalidateQueries(workLogsInvalidates());
    expect(client.getQueryState(query.queryKey)?.isInvalidated).toBe(true);
    client.clear();
  });
});
