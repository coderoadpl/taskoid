import { PAT_ISSUE_SCOPE, type ApiTokenScope, type OAuthScope } from '@taskoid/domain';
import type { TaskBulkOpName } from './bulk.js';
import type { API_ROUTES, STREAM_API_ROUTES } from './routes.js';

export const PROJECT_SCOPE_BY_ROUTE = {
  projects: 'projects:read', projectGet: 'projects:read', projectCreate: 'projects:create', projectUpdate: 'projects:update',
  projectArchive: 'projects:archive', projectUnarchive: 'projects:archive', projectDelete: null, projectRestore: null,
  statuses: 'projects:read', statusGet: 'projects:read', statusCreate: 'projects:update', statusUpdate: 'projects:update', statusDelete: 'projects:update',
  sections: 'projects:read', sectionGet: 'projects:read', sectionCreate: 'projects:update', sectionUpdate: 'projects:update', sectionDelete: 'projects:update', sectionArchive: 'projects:update',
} as const;

export const WORKLOG_SCOPE_BY_ROUTE = {
  workLogs: 'worklogs:read', workLogGet: 'worklogs:read', workLogUpsert: 'worklogs:write', workLogUpdate: 'worklogs:write',
  workLogLinkTask: 'worklogs:write', workLogEvent: 'worklogs:write', workLogRoute: 'worklogs:write', workLogLinkThread: 'worklogs:write',
} as const;

export const T3_SCOPE_BY_ROUTE = {
  t3HostMappings: 'worklogs:read', t3HostMappingPut: 'worklogs:write', t3HostMappingDelete: 'worklogs:write',
} as const;

export const AGENT_FEED_SCOPE_BY_ROUTE = {
  agentFeed: { required: 'projects:read', anyOf: ['worklogs:read', 'audit:read'] },
} as const;

export interface ApiTokenScopeRequirement {
  readonly allOf: readonly OAuthScope[];
  readonly anyOf?: readonly OAuthScope[];
}
type TokenRouteName = keyof typeof API_ROUTES | keyof typeof STREAM_API_ROUTES;
const need = (...allOf: OAuthScope[]): ApiTokenScopeRequirement => ({ allOf });
const projectRoute = (scope: (typeof PROJECT_SCOPE_BY_ROUTE)[keyof typeof PROJECT_SCOPE_BY_ROUTE]) => scope === null ? null : need(scope);

export const API_TOKEN_SCOPE_BY_ROUTE: Readonly<Record<TokenRouteName, ApiTokenScopeRequirement | null>> = {
  projects: projectRoute(PROJECT_SCOPE_BY_ROUTE.projects), projectGet: projectRoute(PROJECT_SCOPE_BY_ROUTE.projectGet),
  projectCreate: projectRoute(PROJECT_SCOPE_BY_ROUTE.projectCreate), projectUpdate: projectRoute(PROJECT_SCOPE_BY_ROUTE.projectUpdate),
  projectDelete: projectRoute(PROJECT_SCOPE_BY_ROUTE.projectDelete), projectRestore: projectRoute(PROJECT_SCOPE_BY_ROUTE.projectRestore),
  projectArchive: projectRoute(PROJECT_SCOPE_BY_ROUTE.projectArchive), projectUnarchive: projectRoute(PROJECT_SCOPE_BY_ROUTE.projectUnarchive),
  statuses: projectRoute(PROJECT_SCOPE_BY_ROUTE.statuses), statusGet: projectRoute(PROJECT_SCOPE_BY_ROUTE.statusGet),
  statusCreate: projectRoute(PROJECT_SCOPE_BY_ROUTE.statusCreate), statusUpdate: projectRoute(PROJECT_SCOPE_BY_ROUTE.statusUpdate),
  statusDelete: projectRoute(PROJECT_SCOPE_BY_ROUTE.statusDelete),
  sections: projectRoute(PROJECT_SCOPE_BY_ROUTE.sections), sectionGet: projectRoute(PROJECT_SCOPE_BY_ROUTE.sectionGet),
  sectionCreate: projectRoute(PROJECT_SCOPE_BY_ROUTE.sectionCreate), sectionUpdate: projectRoute(PROJECT_SCOPE_BY_ROUTE.sectionUpdate),
  sectionDelete: projectRoute(PROJECT_SCOPE_BY_ROUTE.sectionDelete), sectionArchive: projectRoute(PROJECT_SCOPE_BY_ROUTE.sectionArchive),
  currentMe: need('profile:read'), me: need(), workspace: need('workspace:read'), workspaceUpdate: null,
  health: need(), healthLive: need(), healthReady: need(), config: need(), openapi: need(),
  tenants: null, tenantsCreate: null, todos: null, todosCreate: null,
  cards: null, cardsCreate: null, cardsMove: null,
  members: null, membersEnsure: null, membersUpdate: null, membersRemove: null, membersExport: null,
  staff: null, staffGrant: null, staffRevoke: null,
  domains: null, domainsAdd: null, domainsCheck: null, domainsRemove: null,
  tasks: need('tasks:read'), taskGet: need('tasks:read'), tasksCreate: need('tasks:create'), tasksQuick: need('tasks:create'),
  tasksBulk: need('tasks:update'), taskUpdate: need('tasks:update'),
  taskComplete: need('tasks:complete'), taskCancel: need('tasks:complete'), taskReopen: need('tasks:complete'),
  taskDelete: need('tasks:delete'), taskRestore: need('tasks:delete'), trash: null,
  audit: need('audit:read'), auditRevert: null, taskImportedAuditEvents: need('import:run'),
  taskComments: need('comments:read'), commentCreate: need('comments:create'), commentUpdate: need('comments:update'),
  commentDelete: need('comments:delete'), commentRestore: need('comments:delete'),
  taskRelations: need('tasks:read'), taskRelationCreate: need('tasks:update'), taskRelationDelete: need('tasks:update'),
  labels: need('labels:read'), labelGet: need('labels:read'), labelCreate: need('labels:write'), labelUpdate: need('labels:write'),
  labelRestore: need('labels:write'), labelDelete: need('labels:write'),
  epics: need('epics:read'), epicGet: need('epics:read'), epicBatch: need('epics:write'), epicCreate: need('epics:write'),
  epicUpdate: need('epics:write'), epicDelete: need('epics:write'), epicStart: need('epics:write'), epicComplete: need('epics:write'),
  epicCancel: need('epics:write'), epicReopen: need('epics:write'), epicRestore: need('epics:write'),
  workLogs: need(WORKLOG_SCOPE_BY_ROUTE.workLogs), workLogGet: need(WORKLOG_SCOPE_BY_ROUTE.workLogGet),
  workLogUpsert: need(WORKLOG_SCOPE_BY_ROUTE.workLogUpsert), workLogUpdate: need(WORKLOG_SCOPE_BY_ROUTE.workLogUpdate),
  workLogLinkTask: need(WORKLOG_SCOPE_BY_ROUTE.workLogLinkTask), workLogEvent: need(WORKLOG_SCOPE_BY_ROUTE.workLogEvent),
  workLogRoute: need(WORKLOG_SCOPE_BY_ROUTE.workLogRoute), workLogLinkThread: need(WORKLOG_SCOPE_BY_ROUTE.workLogLinkThread),
  t3HostMappings: need(T3_SCOPE_BY_ROUTE.t3HostMappings), t3HostMappingPut: need(T3_SCOPE_BY_ROUTE.t3HostMappingPut),
  t3HostMappingDelete: need(T3_SCOPE_BY_ROUTE.t3HostMappingDelete),
  overview: need('projects:read'), portfolio: need('projects:read'),
  agentFeed: { allOf: [AGENT_FEED_SCOPE_BY_ROUTE.agentFeed.required], anyOf: AGENT_FEED_SCOPE_BY_ROUTE.agentFeed.anyOf },
  changes: need('changes:read'), syncSnapshot: need('projects:read', 'tasks:read'), eventsStream: need('changes:read'),
  tokens: null, tokenCreate: null, tokenRotate: null, tokenRevoke: null, tokenSelfIssue: need(PAT_ISSUE_SCOPE), oauthGrants: null, oauthGrantRevoke: null,
};

export const TASK_BULK_SCOPE_BY_OP: Readonly<Record<TaskBulkOpName, ApiTokenScope>> = {
  create: 'tasks:create', update: 'tasks:update', complete: 'tasks:complete', cancel: 'tasks:complete', reopen: 'tasks:complete',
  delete: 'tasks:delete', restore: 'tasks:delete',
};

export const tokenScopesSatisfy = (granted: readonly string[], requirement: ApiTokenScopeRequirement | null): boolean =>
  requirement !== null && requirement.allOf.every((scope) => granted.includes(scope)) &&
  (!granted.includes(PAT_ISSUE_SCOPE) || requirement.allOf.includes(PAT_ISSUE_SCOPE)) &&
  (requirement.anyOf === undefined || requirement.anyOf.some((scope) => granted.includes(scope)));

export const API_TOKEN_LISTED_ACCESS_ROUTES: readonly TokenRouteName[] = [
  'currentMe', 'me', 'workspace', 'health', 'healthLive', 'healthReady', 'config', 'openapi',
  'projects', 'projectGet', 'projectUpdate', 'projectArchive', 'projectUnarchive',
  'statuses', 'statusGet', 'statusCreate', 'statusUpdate', 'statusDelete',
  'sections', 'sectionGet', 'sectionCreate', 'sectionUpdate', 'sectionDelete', 'sectionArchive',
  'tasks', 'taskGet', 'tasksCreate', 'tasksQuick', 'tasksBulk', 'taskUpdate',
  'taskComplete', 'taskCancel', 'taskReopen', 'taskDelete', 'taskRestore', 'taskImportedAuditEvents',
  'taskRelations', 'taskRelationCreate', 'taskRelationDelete',
  'taskComments', 'commentCreate', 'commentUpdate', 'commentDelete', 'commentRestore',
  'labels', 'labelGet', 'epics', 'epicGet', 'epicBatch', 'epicCreate', 'epicUpdate', 'epicDelete', 'epicRestore',
  'epicStart', 'epicComplete', 'epicCancel', 'epicReopen',
  'workLogs', 'workLogGet', 'workLogUpsert', 'workLogUpdate', 'workLogLinkTask', 'workLogEvent', 'workLogRoute', 'workLogLinkThread',
  't3HostMappings', 'audit', 'changes', 'syncSnapshot', 'overview', 'portfolio', 'agentFeed', 'eventsStream',
];

const NEW_PROJECT = 'a new project would fall outside the token project list';
const WORKSPACE_LABELS = 'labels are workspace-wide; changing one rewrites tasks in every project';
const WORKSPACE_T3 = 'T3 host mappings route work logs for the whole workspace';
const SELF_ISSUE = 'a self-issued API token could reach projects outside the token project list';

export const API_TOKEN_LISTED_DENIED_ROUTES: Readonly<Partial<Record<TokenRouteName, string>>> = {
  projectCreate: NEW_PROJECT,
  labelCreate: WORKSPACE_LABELS, labelUpdate: WORKSPACE_LABELS, labelDelete: WORKSPACE_LABELS, labelRestore: WORKSPACE_LABELS,
  t3HostMappingPut: WORKSPACE_T3, t3HostMappingDelete: WORKSPACE_T3,
  tokenSelfIssue: SELF_ISSUE,
};
