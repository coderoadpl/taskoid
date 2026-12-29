import { taskCreateInputSchema, tasksFilterSchema } from './task.js';
import { describe, expect, it } from 'vitest';

import {
  API_PATHS,
  API_ROUTES,
  authConfigOutputSchema,
  tasksListOutputSchema,
  taskWriteOutputSchema,
  domainAddOutputSchema,
  domainCheckOutputSchema,
  healthLiveOutputSchema,
  healthOutputSchema,
  healthReadyOutputSchema,
  memberEnsureOutputSchema,
  memberListOutputSchema,
  memberRemoveOutputSchema,
  meOutputSchema,
  TENANT_HEADER,
  tenantCreateInputSchema,
  tenantCreateOutputSchema,
  tenantListOutputSchema,
  todoCreateInputSchema,
  todoCreateOutputSchema,
  todoListOutputSchema,
} from './routes.js';

import { writeQuerySchema } from './write.js';

const exampleMember = {
  id: 'm1',
  tenantId: 'acme',
  userId: null,
  email: 'a@b.com',
  displayName: 'Ada',
  tags: ['vip'],
  marketingConsents: [{ channel: 'email', granted: true, updatedAt: '2026-07-10T00:00:00.000Z' }],
  externalCustomerIds: [],
  createdAt: '2026-07-03T00:00:00.000Z',
  lastSeenAt: null,
};

describe('API_ROUTES', () => {
  it('gives every route an HTTP method and an /api path', () => {
    for (const route of Object.values(API_ROUTES)) {
      expect(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).toContain(route.method);
      expect(route.path.startsWith('/api/')).toBe(true);
    }
  });

  it('uses safe verbs for reads and unsafe verbs for writes', () => {
    expect(API_ROUTES.health.method).toBe('GET');
    expect(API_ROUTES.me.method).toBe('GET');
    expect(API_ROUTES.tenants.method).toBe('GET');
    expect(API_ROUTES.tenantsCreate.method).toBe('POST');
    expect(API_ROUTES.todos.method).toBe('GET');
    expect(API_ROUTES.todosCreate.method).toBe('POST');
    expect(API_ROUTES.members.method).toBe('GET');
    expect(API_ROUTES.membersEnsure.method).toBe('POST');
    expect(API_ROUTES.membersUpdate.method).toBe('POST');
    expect(API_ROUTES.membersRemove.method).toBe('POST');
    expect(API_ROUTES.membersExport.method).toBe('GET');
  });
});

describe('Taskoid v1 routes (ADR-0009)', () => {
  it('serve the task resource only under /api/v1 with plain resource verbs', () => {
    expect(API_ROUTES.tasks).toEqual({ method: 'GET', path: '/api/v1/tasks', contract: {
      output: tasksListOutputSchema, query: tasksFilterSchema, response: 'envelope',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'],
    } });
    expect(API_ROUTES.tasksCreate).toEqual({ method: 'POST', path: '/api/v1/tasks', contract: {
      input: taskCreateInputSchema, output: taskWriteOutputSchema, query: writeQuerySchema, response: 'envelope',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused', 'conflict', 'not_found'],
    } });
    expect(API_PATHS.tasks).toBe('/api/v1/tasks');
  });
});

describe('API_PATHS', () => {
  it('mirrors the GET route paths', () => {
    expect(API_PATHS.health).toBe(API_ROUTES.health.path);
    expect(API_PATHS.me).toBe(API_ROUTES.me.path);
    expect(API_PATHS.tenants).toBe(API_ROUTES.tenants.path);
    expect(API_PATHS.todos).toBe(API_ROUTES.todos.path);
  });
});

describe('TENANT_HEADER', () => {
  it('is the lowercase tenant selector header', () => {
    expect(TENANT_HEADER).toBe('x-tenant');
  });
});

describe('route schemas parse their example payloads', () => {
  it('authConfigOutputSchema carries the sign-in block', () => {
    const dormant = { googleEnabled: false, emailEnabled: true, signIn: { policy: 'open', together: false } };
    expect(authConfigOutputSchema.parse(dormant)).toEqual(dormant);
    const pinned = { googleEnabled: false, emailEnabled: false, signIn: { policy: 'together-only', together: true } };
    expect(authConfigOutputSchema.parse(pinned)).toEqual(pinned);
    expect(authConfigOutputSchema.parse({ googleEnabled: false, signIn: dormant.signIn })).toEqual(dormant);
    expect(authConfigOutputSchema.safeParse({ googleEnabled: false }).success).toBe(false);
    expect(authConfigOutputSchema.safeParse({ ...dormant, signIn: { policy: 'closed', together: false } }).success).toBe(false);
  });

  it('healthOutputSchema', () => {
    const example = { status: 'ok', version: '0.1.0', sha: 'deadbeef', database: 'up' };
    expect(healthOutputSchema.parse(example)).toEqual(example);
    expect(healthOutputSchema.safeParse({ ...example, database: 'sideways' }).success).toBe(false);
    expect(healthOutputSchema.safeParse({ status: 'ok', version: '0.1.0', database: 'up' }).success).toBe(false);
  });

  it('health outputs accept an optional migration state', () => {
    const migrations = { state: 'pending', applied: 29, expected: 31 };
    const example = { status: 'ok', version: '0.1.0', sha: 'deadbeef', database: 'up', migrations };
    expect(healthOutputSchema.parse(example)).toEqual(example);
    expect(healthReadyOutputSchema.parse(example)).toEqual(example);
    expect(healthOutputSchema.safeParse({ ...example, migrations: { ...migrations, state: 'later' } }).success).toBe(false);
    expect(healthOutputSchema.safeParse({ ...example, migrations: { ...migrations, applied: -1 } }).success).toBe(false);
  });

  it('healthLiveOutputSchema carries attestation without a database field', () => {
    const example = { status: 'ok', version: '0.1.0', sha: 'deadbeef' };
    expect(healthLiveOutputSchema.parse(example)).toEqual(example);
    expect(healthLiveOutputSchema.safeParse({ ...example, sha: undefined }).success).toBe(false);
  });

  it('healthReadyOutputSchema only accepts database up', () => {
    const example = { status: 'ok', version: '0.1.0', sha: 'deadbeef', database: 'up' };
    expect(healthReadyOutputSchema.parse(example)).toEqual(example);
    expect(healthReadyOutputSchema.safeParse({ ...example, database: 'down' }).success).toBe(false);
  });

  it('meOutputSchema with a tenant', () => {
    const example = {
      userId: 'u1',
      email: 'a@b.com',
      name: 'Ada',
      emailVerified: true,
      tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' },
    };
    expect(meOutputSchema.parse(example)).toEqual(example);
  });

  it('meOutputSchema with a null tenant', () => {
    const example = { userId: 'u1', email: 'a@b.com', name: 'Ada', emailVerified: false, tenant: null };
    expect(meOutputSchema.parse(example).tenant).toBeNull();
  });

  it('tenantListOutputSchema', () => {
    const example = {
      tenants: [{ tenant: { id: 't1', slug: 'acme', name: 'Acme' }, staffRole: 'admin' }],
      canCreateTenant: true,
    };
    expect(tenantListOutputSchema.parse(example)).toEqual(example);
  });

  it('todoListOutputSchema', () => {
    const example = {
      todos: [
        {
          id: 't1',
          tenantId: 'acme',
          title: 'Buy milk',
          createdBy: 'u1',
          createdAt: '2026-07-03T00:00:00.000Z',
        },
      ],
    };
    expect(todoListOutputSchema.parse(example)).toEqual(example);
  });

  it('tenantCreateInputSchema', () => {
    const example = { slug: 'acme', name: 'Acme' };
    expect(tenantCreateInputSchema.parse(example)).toEqual(example);
    expect(tenantCreateInputSchema.safeParse({ slug: 'acme' }).success).toBe(false);
  });

  it('tenantCreateOutputSchema', () => {
    const example = { tenant: { id: 't1', slug: 'acme', name: 'Acme' } };
    expect(tenantCreateOutputSchema.parse(example)).toEqual(example);
  });

  it('todoCreateInputSchema trims the title', () => {
    expect(todoCreateInputSchema.parse({ title: '  hi  ' })).toEqual({ title: 'hi' });
    expect(todoCreateInputSchema.safeParse({ title: '' }).success).toBe(false);
  });

  it('todoCreateOutputSchema', () => {
    const example = {
      todo: {
        id: 't1',
        tenantId: 'acme',
        title: 'Buy milk',
        createdBy: 'u1',
        createdAt: '2026-07-03T00:00:00.000Z',
      },
    };
    expect(todoCreateOutputSchema.parse(example)).toEqual(example);
  });

  it('memberListOutputSchema', () => {
    const example = { members: [exampleMember] };
    expect(memberListOutputSchema.parse(example)).toEqual(example);
  });

  it('memberEnsureOutputSchema carries the created flag', () => {
    const example = { member: exampleMember, created: true };
    expect(memberEnsureOutputSchema.parse(example)).toEqual(example);
    expect(memberEnsureOutputSchema.safeParse({ member: exampleMember }).success).toBe(false);
  });

  it('memberRemoveOutputSchema reports the cascade counts', () => {
    const example = { memberId: 'm1', deleted: { members: 1 } };
    expect(memberRemoveOutputSchema.parse(example)).toEqual(example);
  });

  it('domain add/check outputs accept additive required DNS records', () => {
    const domain = {
      id: 'd1',
      tenantId: 'acme',
      domain: 'shop.example.com',
      kind: 'custom',
      verified: false,
    };
    const requiredDnsRecords = [
      {
        type: 'TXT',
        name: '_vercel.example.com',
        value: 'vc-domain-verify=shop.example.com,token-123',
        purpose: 'ownership-verification',
      },
    ];

    expect(domainAddOutputSchema.parse({ domain, requiredDnsRecords })).toEqual({
      domain,
      requiredDnsRecords,
    });
    expect(
      domainCheckOutputSchema.parse({
        domain,
        check: { resolved: false, detail: 'pending' },
        requiredDnsRecords,
      }),
    ).toEqual({
      domain,
      check: { resolved: false, detail: 'pending' },
      requiredDnsRecords,
    });
    expect(domainAddOutputSchema.safeParse({ domain }).success).toBe(true);
    expect(
      domainAddOutputSchema.safeParse({
        domain,
        requiredDnsRecords: [{ ...requiredDnsRecords[0], purpose: 'other' }],
      }).success,
    ).toBe(false);
  });
});
