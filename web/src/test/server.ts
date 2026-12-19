import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import pkg from '../../../package.json' with { type: 'json' };

/**
 * The unauthenticated client-config read fires on mount of the pre-auth pages
 * (LoginPage), so a default handler keeps `onUnhandledRequest: 'error'` happy
 * without every test re-declaring it. A test that needs Google on can override
 * this with its own `server.use(...)`.
 */
export const server = setupServer(
  http.get('*/api/v1/projects', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })),
  http.get('*/api/v1/epics', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })),
  http.get('*/api/v1/labels', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })),
  http.get('*/api/v1/statuses', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })),
  http.get('*/api/v1/workspaces/current', () => HttpResponse.json({ ok: true, data: {
    id: 'wsp_01kc000000e008000000000001', name: 'Acme', slug: 'acme', timezone: 'UTC', weekStart: 1, locale: 'en',
    createdAt: '2026-11-24T00:00:00.000Z',
  } })),
  http.get('*/api/config', () => HttpResponse.json({ ok: true, data: { googleEnabled: false, signIn: { policy: 'open', together: false } } })),
  http.get('*/api/health', () =>
    HttpResponse.json({
      ok: true,
      data: { status: 'ok', version: pkg.version, sha: 'unknown', database: 'up' },
    }),
  ),
  // SettingsPage's PasskeySection reads the passkey roster on mount; a default
  // empty list keeps every page-level test that isn't about passkeys quiet. A
  // passkey-focused test overrides this with its own `server.use(...)`.
  http.get('*/passkey/list-user-passkeys', () => HttpResponse.json([])),
  http.get('*/api/v1/oauth-grants', () =>
    HttpResponse.json({
      type: 'https://github.com/coderoadpl/taskoid/blob/main/docs/errors.md#not_found', title: 'not found', status: 404,
      detail: 'Not found', instance: '/api/v1/oauth-grants', ok: false, code: 'not_found', requestId: 'test-request', retryable: false,
    }, {
      status: 404, headers: { 'content-type': 'application/problem+json' },
    })),
  http.get('*/api/v1/tokens', () => HttpResponse.json({ ok: true, data: { items: [] } })),
);
