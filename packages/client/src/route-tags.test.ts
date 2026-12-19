import { expect, expectTypeOf, it } from 'vitest';

import { API_ROUTES, PUBLIC_API_ROUTES } from '@taskoid/contract';

import type { ApiClient, ReadResult, WriteResult } from './http.js';

const registry = { ...API_ROUTES, ...PUBLIC_API_ROUTES };

const clientMethods = {
  projects: 'projects', projectGet: 'projectGet',
  projectCreate: 'projectCreate',
  projectUpdate: 'projectUpdate',
  projectDelete: 'projectDelete',
  projectArchive: 'projectArchive', projectRestore: 'projectRestore',
  projectUnarchive: 'projectUnarchive',
  statuses: 'statuses', statusGet: 'statusGet',
  statusCreate: 'statusCreate',
  statusUpdate: 'statusUpdate',
  statusDelete: 'statusDelete',
  sections: 'sections', sectionGet: 'sectionGet',
  sectionCreate: 'sectionCreate',
  sectionUpdate: 'sectionUpdate',
  sectionDelete: 'sectionDelete',
  sectionArchive: 'sectionArchive',
  openapi: 'openapi',
  health: 'health',
  healthLive: 'healthLive',
  healthReady: 'healthReady',
  config: 'config',
  me: 'me',
  currentMe: 'currentMe', workspace: 'workspace', workspaceUpdate: 'updateWorkspace',
  tenants: 'listTenants',
  tenantsCreate: 'createTenant',
  todos: 'listTodos',
  todosCreate: 'addTodo',
  taskGet: 'getTask', labels: 'listLabels', labelGet: 'getLabel', labelCreate: 'addLabel', labelUpdate: 'updateLabel', labelDelete: 'deleteLabel', labelRestore: 'restoreLabel', taskDelete: 'deleteTask', taskRestore: 'restoreTask', tasksBulk: 'bulkTasks', tasksQuick: 'quickAddTask', trash: 'listTrash', auditRevert: 'revertAudit',
  taskComments: 'listComments', commentCreate: 'addComment', commentUpdate: 'editComment', commentDelete: 'deleteComment', commentRestore: 'restoreComment',
  taskRelations: 'listTaskRelations', taskRelationCreate: 'addTaskRelation', taskRelationDelete: 'deleteTaskRelation',
  taskUpdate: 'updateTask', taskComplete: 'completeTask', taskCancel: 'cancelTask', taskReopen: 'reopenTask',
  tasks: 'listTasks',
  epics: 'listEpics', epicGet: 'getEpic', epicCreate: 'createEpic', epicBatch: 'commitEpicBatch', taskImportedAuditEvents: 'importAuditEvents', epicUpdate: 'updateEpic', epicDelete: 'deleteEpic',
  epicStart: 'startEpic', epicComplete: 'completeEpic', epicCancel: 'cancelEpic', epicReopen: 'reopenEpic', epicRestore: 'restoreEpic',
  workLogs: 'listWorkLogs', workLogGet: 'getWorkLog', workLogUpsert: 'upsertWorkLog', workLogUpdate: 'updateWorkLog',
  workLogLinkTask: 'linkWorkLogTask', workLogEvent: 'addWorkLogEvent', workLogRoute: 'routeWorkLog', workLogLinkThread: 'linkWorkLogThread',
  t3HostMappings: 'listT3HostMappings', t3HostMappingPut: 'mapT3Host', t3HostMappingDelete: 'unmapT3Host',
  tokens: 'listTokens', tokenCreate: 'createToken', tokenSelfIssue: 'selfIssueToken', tokenRotate: 'rotateToken', tokenRevoke: 'revokeToken',
  audit: 'listAudit', changes: 'listChanges', portfolio: 'portfolio', overview: 'overview', agentFeed: 'agentFeed', syncSnapshot: 'getSyncSnapshot',
  tasksCreate: 'addTask',
  cards: 'listCards',
  cardsCreate: 'addCard',
  cardsMove: 'moveCard',
  members: 'listMembers',
  membersEnsure: 'ensureMember',
  membersUpdate: 'updateMember',
  membersRemove: 'removeMember',
  membersExport: 'exportMember',
  staff: 'listStaff',
  staffGrant: 'grantStaff',
  staffRevoke: 'revokeStaff',
  domains: 'listDomains',
  domainsAdd: 'addDomain',
  domainsCheck: 'checkDomain',
  domainsRemove: 'removeDomain',
  oauthGrants: 'listOAuthGrants',
  oauthGrantRevoke: 'revokeOAuthGrant',
  tenantDiscovery: 'publicTenantDiscovery',
  tenantProfile: 'publicTenantProfile',
} as const satisfies Record<keyof typeof registry, keyof ApiClient>;

type RouteTags = {
  [K in keyof typeof registry]: Awaited<ReturnType<ApiClient[(typeof clientMethods)[K]]>>;
};

type MismatchedTags = {
  [K in keyof typeof registry]: (typeof registry)[K]['method'] extends 'GET'
    ? RouteTags[K] extends ReadResult<unknown>
      ? RouteTags[K] extends WriteResult<unknown> ? K : never
      : K
    : RouteTags[K] extends WriteResult<unknown>
      ? RouteTags[K] extends ReadResult<unknown> ? K : never
      : K;
}[keyof typeof registry];

it('brands every registry route as a read only for GET and a write otherwise', () => {
  expect(Object.keys(clientMethods).sort()).toEqual(Object.keys(registry).sort());
  expectTypeOf<MismatchedTags>().toEqualTypeOf<never>();
  expectTypeOf<ReadResult<unknown>>().not.toMatchTypeOf<WriteResult<unknown>>();
  expectTypeOf<WriteResult<unknown>>().not.toMatchTypeOf<ReadResult<unknown>>();
});
