import { describe, expect, it } from 'vitest';

import { API_COLLECTION_INTENTS, API_ITEM_INTENTS, API_ROUTES, PUBLIC_API_ROUTES, STREAM_API_ROUTES } from './routes.js';

const LEGACY_ROUTES: readonly string[] = Object.freeze([
  'health GET /api/health',
  'healthLive GET /api/health/live',
  'healthReady GET /api/health/ready',
  'config GET /api/config',
  'me GET /api/me',
  'tenants GET /api/tenants',
  'tenantsCreate POST /api/tenants',
  'todos GET /api/todos',
  'todosCreate POST /api/todos',
  'cards GET /api/cards',
  'cardsCreate POST /api/cards',
  'cardsMove POST /api/cards/move',
  'members GET /api/members',
  'membersEnsure POST /api/members',
  'membersUpdate POST /api/members/update',
  'membersRemove POST /api/members/remove',
  'membersExport GET /api/members/export',
  'staff GET /api/staff',
  'staffGrant POST /api/staff',
  'staffRevoke POST /api/staff/revoke',
  'domains GET /api/domains',
  'domainsAdd POST /api/domains',
  'domainsCheck POST /api/domains/check',
  'domainsRemove POST /api/domains/remove',
  'tenantDiscovery GET /api/public/tenants/:slug',
  'tenantProfile GET /api/public/tenants/:slug/v/:version',
]);

const NON_COLLECTION_V1_PATHS: readonly string[] = [
  '/api/v1/openapi.json', '/api/v1/audit', '/api/v1/me', '/api/v1/workspaces/current', '/api/v1/trash', '/api/v1/events/stream', '/api/v1/sync/snapshot', '/api/v1/portfolio',
  '/api/v1/overview', '/api/v1/agent-feed',
];
const NON_COLLECTION_V1_INTENTS: readonly string[] = ['POST /api/v1/audit/:id/revert'];
const NESTED_V1_ITEM_ROUTES: readonly string[] = [
  'DELETE /api/v1/tasks/:id/relations/:relationId', 'PUT /api/v1/worklogs/by-session/:agentKind/:id', 'PUT /api/v1/worklogs/:id/tasks/:taskId',
];

const METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];
const intents: readonly string[] = API_ITEM_INTENTS;
const RESOURCE_PATH = /^\/api\/v1\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*s(?:\/(?:\{id\}|:id)(?:\/[a-z][a-z-]*)?)?$/;
const COLLECTION_INTENT_PATH = /^\/api\/v1\/([a-z][a-z0-9]*(?:-[a-z0-9]+)*s)\/([a-z][a-z-]*)$/;

const violations = (name: string, method: string, path: string): string[] => {
  if (path === '/api/v1/workspaces/current' && method === 'PATCH') return [];
  if (LEGACY_ROUTES.includes(`${name} ${method} ${path}`)) return [];
  if (NON_COLLECTION_V1_INTENTS.includes(`${method} ${path}`)) return [];
  if (NESTED_V1_ITEM_ROUTES.includes(`${method} ${path}`)) return [];
  const errors: string[] = [];
  if (!METHODS.includes(method)) errors.push('method');
  const collectionIntent = COLLECTION_INTENT_PATH.exec(path);
  const allowedCollectionIntent = method === 'POST' && Object.entries(API_COLLECTION_INTENTS).some(
    ([resource, allowed]) => resource === collectionIntent?.[1] && allowed.some((intent) => intent === collectionIntent[2]),
  );
  if (!RESOURCE_PATH.test(path) && !allowedCollectionIntent && !(method === 'GET' && NON_COLLECTION_V1_PATHS.includes(path))) {
    errors.push('path');
  }
  const segments = path.split('/');
  const subResource = segments.at(-1) ?? '';
  if (method === 'POST' && segments.length > 4 && subResource !== ':id' && subResource !== '{id}' &&
      (segments.length === 5 ? !allowedCollectionIntent : !intents.includes(subResource))) {
    errors.push('intent');
  }
  return errors;
};

const registry = { ...API_ROUTES, ...PUBLIC_API_ROUTES, ...STREAM_API_ROUTES };

describe('ADR-0009 registry-wide route policy', () => {
  it.each(Object.entries(registry))('%s is v1 or an exact grandfathered route', (name, route) => {
    expect(violations(name, route.method, route.path)).toEqual([]);
  });

  it('allows only the closed GET singleton paths', () => {
    for (const path of NON_COLLECTION_V1_PATHS) {
      expect(violations('singleton', 'GET', path)).toEqual([]);
      expect(violations('singleton', 'POST', path)).toContain('path');
    }
    expect(violations('profile', 'GET', '/api/v1/profile')).toContain('path');
    expect(violations('revert', 'POST', '/api/v1/audit/:id/revert')).toEqual([]);
    for (const [method, path] of [['GET', '/api/v1/audit/:id/revert'], ['POST', '/api/v1/audit/:id/apply'], ['POST', '/api/v1/trash/:id/restore']] as const) {
      expect(violations('singular', method, path)).not.toEqual([]);
    }
  });

  it('rejects new unversioned routes, including new names reusing a legacy path', () => {
    expect(violations('notes', 'GET', '/api/notes')).toContain('path');
    expect(violations('newTodos', 'GET', '/api/todos')).toContain('path');
    expect(violations('tenantDiscoveryV2', 'GET', '/api/public/tenants/:slug')).toContain('path');
    expect(violations('todos', 'DELETE', '/api/todos')).toContain('path');
  });

  it('allows the legacy exemption list to shrink but not grow beyond its migration baseline', () => {
    expect(LEGACY_ROUTES.length).toBeLessThanOrEqual(26);
    expect(new Set(LEGACY_ROUTES).size).toBe(LEGACY_ROUTES.length);
    for (const route of LEGACY_ROUTES) {
      expect(route.split(' ')[2]).toMatch(/^\/api\/(?!v1(?:\/|$))/);
    }
  });

  it('accepts resource verbs, id placeholders and the closed collection intents', () => {
    for (const method of METHODS) {
      expect(violations('notes', method, '/api/v1/notes')).toEqual([]);
      expect(violations('note', method, '/api/v1/notes/{id}')).toEqual([]);
      expect(violations('note', method, '/api/v1/notes/:id')).toEqual([]);
    }
    for (const intent of API_ITEM_INTENTS) {
      expect(violations('intent', 'POST', `/api/v1/tasks/{id}/${intent}`)).toEqual([]);
      expect(violations('intent', 'POST', `/api/v1/tasks/${intent}`)).toContain('path');
    }
    for (const [resource, allowed] of Object.entries(API_COLLECTION_INTENTS)) {
      for (const intent of allowed) {
        expect(violations('intent', 'POST', `/api/v1/${resource}/${intent}`)).toEqual([]);
        expect(violations('intent', 'GET', `/api/v1/${resource}/${intent}`)).toContain('path');
        expect(violations('intent', 'POST', `/api/v1/${resource}/{id}/${intent}`)).toContain('intent');
        expect(violations('intent', 'POST', `/api/v1/notes/${intent}`)).toContain('path');
      }
    }
    expect(violations('intent', 'POST', '/api/v1/tasks/self-issue')).toContain('path');
    expect(new Set(API_ITEM_INTENTS).size).toBe(API_ITEM_INTENTS.length);
  });

  it('allows a nested id only for the task relation DELETE exception', () => {
    const path = '/api/v1/tasks/:id/relations/:relationId';
    expect(violations('relation', 'DELETE', path)).toEqual([]);
    for (const method of METHODS.filter((verb) => verb !== 'DELETE')) {
      expect(violations('relation', method, path)).toContain('path');
    }
    for (const unrelated of ['/api/v1/projects/:id/relations/:relationId', '/api/v1/tasks/:id/labels/:labelId', path + '/restore']) {
      expect(violations('invalid', 'DELETE', unrelated)).toContain('path');
    }
  });

  it('rejects singular resources, noncanonical shapes, unsupported methods and open-ended intents', () => {
    for (const path of ['/api/v1/task', '/api/v1/tasks/', '/api/v2/tasks', '/api/v1/tasks/{id}/a/b', '/api/v1/tasks/arbitrary']) {
      expect(violations('invalid', 'GET', path)).toContain('path');
    }
    expect(violations('invalid', 'OPTIONS', '/api/v1/tasks')).toContain('method');
    expect(violations('invalid', 'POST', '/api/v1/tasks/{id}/finish')).toContain('intent');
    expect(violations('invalid', 'POST', '/api/v1/tasks/finish')).toContain('intent');
  });
});
