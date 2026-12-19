import { API_TOKEN_LISTED_ACCESS_ROUTES, API_TOKEN_SCOPE_BY_ROUTE, tokenScopesSatisfy } from '@taskoid/contract';
import type { ApiTokenScope } from '@taskoid/domain';

export interface McpTokenGrant {
  scopes: readonly string[];
  projectAccess: { mode: string };
}

type RouteName = keyof typeof API_TOKEN_SCOPE_BY_ROUTE;

interface ToolAccess {
  routes: readonly RouteName[];
  scopes?: readonly ApiTokenScope[];
}

export const MCP_TOOL_ACCESS = {
  get_context: { routes: ['currentMe'] },
  find_tasks: { routes: ['tasks'] },
  get_tasks: { routes: ['taskGet'] },
  create_tasks: { routes: ['tasksBulk'], scopes: ['tasks:create'] },
  update_tasks: { routes: ['tasksBulk'] },
  complete_tasks: { routes: ['tasksBulk'], scopes: ['tasks:complete'] },
  add_comments: { routes: ['commentCreate'] },
  link_session: { routes: ['workLogLinkTask'] },
  append_session_event: { routes: ['workLogEvent'] },
  get_changes: { routes: ['changes'] },
  list_epics: { routes: ['epics'] },
  create_epic: { routes: ['epicCreate'] },
  update_epic: { routes: ['epicUpdate', 'epicStart', 'epicComplete', 'epicCancel', 'epicReopen'] },
} as const satisfies Record<string, ToolAccess>;

export const MCP_RESOURCE_ACCESS = {
  task: { routes: ['taskGet'] },
  projectContext: { routes: ['projectGet', 'statuses', 'tasks'] },
} as const satisfies Record<string, ToolAccess>;

const listedAccessRoutes = new Set<string>(API_TOKEN_LISTED_ACCESS_ROUTES);
const toolAccess = new Map<string, ToolAccess>(Object.entries(MCP_TOOL_ACCESS));

export const grantAllows = (grant: McpTokenGrant | undefined, access: ToolAccess | undefined): boolean => {
  if (grant === undefined) return true;
  if (access === undefined) return false;
  const routesReachable = access.routes.every((route) => tokenScopesSatisfy(grant.scopes, API_TOKEN_SCOPE_BY_ROUTE[route]) &&
    (grant.projectAccess.mode !== 'listed' || listedAccessRoutes.has(route)));
  return routesReachable && (access.scopes ?? []).every((scope) => grant.scopes.includes(scope));
};

export const toolAllowed = (grant: McpTokenGrant | undefined, toolName: string): boolean =>
  grantAllows(grant, toolAccess.get(toolName));
