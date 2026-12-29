import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { tokensScopes } from '@taskoid/client';
import { HTTP_STATUS_BY_ERROR_CODE, projectListItemToWire, toProblem } from '@taskoid/contract';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { TOKEN_PRESET_SCOPES } from './token-presets.js';
import { TokensSection } from './TokensSection.js';

const SECRET = `taskoid_test_v1_${'a'.repeat(24)}_${'B'.repeat(43)}_${'0'.repeat(8)}`;
const ROTATED_SECRET = `taskoid_test_v1_${'b'.repeat(24)}_${'C'.repeat(43)}_${'1'.repeat(8)}`;
const RAW_TOKEN = /taskoid_(live|test|self)_v1_[0-9a-f]{24}_/;

const token = (over: Record<string, unknown> = {}) => ({
  id: 'tok_01kc000000e008000000000001',
  name: 'Laptop agent',
  kind: 'personal',
  displayPrefix: 'taskoid_test_v1_aaaaaa…',
  scopes: [...TOKEN_PRESET_SCOPES.read],
  projectAccess: { mode: 'all_including_future' },
  agent: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  expiresAt: '2099-03-01T10:00:00.000Z',
  lastUsedAt: '2026-12-18T09:00:00.000Z',
  revokedAt: null,
  rotatedFromId: null,
  ...over,
});

const problem = (code: 'not_found' | 'unavailable' | 'internal' | 'recent_auth_required') =>
  HttpResponse.json(
    toProblem({ code, message: code }, { instance: '/api/v1/tokens', requestId: 'req-1' }),
    { status: HTTP_STATUS_BY_ERROR_CODE[code], headers: { 'content-type': 'application/problem+json' } },
  );

const website = projectListItemToWire({
  id: '018f1234-5678-7000-8000-000000000003', tenantId: 't1', parentId: null, key: 'WEB', name: 'Website', description: '', color: 'orange',
  icon: null, sensitivity: 'normal', estimateScheme: 'count', isInbox: false, archivedAt: null, deletedAt: null,
  createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z', version: 1,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TokensSection', () => {
  it('lists prefix, access, projects, expiry, last use and status without any secret', async () => {
    server.use(
      http.get('*/api/v1/tokens', () =>
        HttpResponse.json({
          ok: true,
          data: {
            items: [
              token(),
              token({
                id: 'tok_01kc000000e008000000000002', name: 'CI writer', displayPrefix: 'taskoid_test_v1_bbbbbb…',
                scopes: ['tasks:read', 'tasks:create'], projectAccess: { mode: 'listed', projectIds: [website.id] },
                lastUsedAt: null, revokedAt: '2026-12-10T10:00:00.000Z',
              }),
              token({ id: 'tok_01kc000000e008000000000003', name: 'Old script', expiresAt: '2026-01-01T00:00:00.000Z' }),
            ],
          },
        }),
      ),
    );

    renderWithProviders(<TokensSection />);

    const list = await screen.findByRole('list', { name: 'API tokens' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    const row = (index: number) => {
      const element = rows[index];
      if (element === undefined) throw new Error(`missing row ${index}`);
      return within(element);
    };
    expect(row(0).getByText(/taskoid_test_v1_aaaaaa… · Read only · All projects, including future ones · expires .* · last used/)).toBeInTheDocument();
    expect(row(0).getByText('active')).toBeInTheDocument();
    expect(row(0).getByRole('button', { name: 'rotate' })).toBeInTheDocument();
    expect(row(1).getByText(/2 scopes · 1 project · .* · never used/)).toBeInTheDocument();
    expect(row(1).getByText('revoked')).toBeInTheDocument();
    expect(row(1).queryByRole('button', { name: 'revoke' })).not.toBeInTheDocument();
    expect(row(2).getByText('expired')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(RAW_TOKEN);
  });

  it('creates a token and reveals the secret once, with a warning and a copy button', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    let items = [token()];
    server.use(
      http.get('*/api/v1/tokens', () => HttpResponse.json({ ok: true, data: { items } })),
      http.post('*/api/v1/tokens', async ({ request }) => {
        bodies.push(await request.json());
        const created = token({ id: 'tok_01kc000000e008000000000009', name: 'New agent' });
        items = [...items, created];
        return HttpResponse.json({ ok: true, data: { token: created, secret: SECRET } });
      }),
    );

    renderWithProviders(<TokensSection />);

    await user.type(await screen.findByLabelText('token name'), 'New agent');
    await user.click(screen.getByRole('button', { name: 'create token' }));

    const dialog = await screen.findByRole('dialog', { name: 'Copy your new token' });
    expect(within(dialog).getByText(/only time Taskoid shows this token/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('new API token')).toHaveValue(SECRET);
    expect(bodies).toEqual([{
      name: 'New agent',
      scopes: [...TOKEN_PRESET_SCOPES.read],
      projectAccess: { mode: 'all_including_future' },
      expiresInDays: 90,
    }]);

    await user.click(within(dialog).getByRole('button', { name: 'copy token' }));
    expect(writeText).toHaveBeenCalledWith(SECRET);
    expect(await within(dialog).findByText('Copied to the clipboard.')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'I have stored it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('New agent')).toBeInTheDocument();
    expect(screen.queryByDisplayValue(SECRET)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(RAW_TOKEN);
  });

  it('binds a new token to an agent and lists it as that agent', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    let items = [token()];
    server.use(
      http.get('*/api/v1/tokens', () => HttpResponse.json({ ok: true, data: { items } })),
      http.post('*/api/v1/tokens', async ({ request }) => {
        bodies.push(await request.json());
        const created = token({ id: 'tok_01kc000000e008000000000009', name: 'Agent', kind: 'agent', agent: { kind: 'codex', host: 'laptop' } });
        items = [...items, created];
        return HttpResponse.json({ ok: true, data: { token: created, secret: SECRET } });
      }),
    );

    renderWithProviders(<TokensSection />);

    await user.type(await screen.findByLabelText('token name'), 'Agent');
    expect(screen.queryByLabelText('agent machine')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('used by'));
    await user.click(await screen.findByRole('option', { name: 'codex' }));
    expect(screen.getByRole('button', { name: 'create token' })).toBeDisabled();
    await user.type(screen.getByLabelText('agent machine'), 'not a host');
    expect(screen.getByRole('button', { name: 'create token' })).toBeDisabled();
    await user.clear(screen.getByLabelText('agent machine'));
    await user.type(screen.getByLabelText('agent machine'), 'laptop');
    await user.click(screen.getByRole('button', { name: 'create token' }));

    await user.click(await screen.findByRole('button', { name: 'I have stored it' }));
    expect(bodies).toEqual([expect.objectContaining({ name: 'Agent', agent: { kind: 'codex', host: 'laptop' } })]);
    expect(await screen.findByText(/codex @ laptop/)).toBeInTheDocument();
  });

  it('limits a new token to the selected projects', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    server.use(
      http.get('*/api/v1/projects', () => HttpResponse.json({ ok: true, data: { items: [website], nextCursor: null } })),
      http.post('*/api/v1/tokens', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ok: true, data: { token: token(), secret: SECRET } });
      }),
    );

    renderWithProviders(<TokensSection />);

    await user.type(await screen.findByLabelText('token name'), 'Web only');
    await user.click(screen.getByLabelText('Selected projects only'));
    expect(screen.getByRole('button', { name: 'create token' })).toBeDisabled();
    await user.click(await screen.findByLabelText('WEB · Website'));
    await user.click(screen.getByRole('button', { name: 'create token' }));

    await screen.findByRole('dialog', { name: 'Copy your new token' });
    expect(bodies).toEqual([expect.objectContaining({ projectAccess: { mode: 'listed', projectIds: [website.id] } })]);
  });

  it('rotates a leaked token with immediate revocation and shows the new secret once', async () => {
    const user = userEvent.setup();
    const calls: { path: string; body: unknown }[] = [];
    server.use(
      http.get('*/api/v1/tokens', () => HttpResponse.json({ ok: true, data: { items: [token()] } })),
      http.post('*/api/v1/tokens/:id/rotate', async ({ request, params }) => {
        calls.push({ path: String(params.id), body: await request.json() });
        return HttpResponse.json({ ok: true, data: { token: token({ id: 'tok_01kc000000e008000000000004', rotatedFromId: 'tok_01kc000000e008000000000001' }), secret: ROTATED_SECRET } });
      }),
    );

    renderWithProviders(<TokensSection />);

    await user.click(await screen.findByRole('button', { name: 'rotate' }));
    const confirm = await screen.findByRole('dialog', { name: 'Rotate this token?' });
    expect(within(confirm).getByLabelText(/Planned rotation/)).toBeChecked();
    await user.click(within(confirm).getByLabelText(/Leaked or compromised/));
    await user.click(within(confirm).getByRole('button', { name: 'Rotate' }));

    const reveal = await screen.findByRole('dialog', { name: 'Copy your new token' });
    expect(within(reveal).getByLabelText('new API token')).toHaveValue(ROTATED_SECRET);
    expect(calls).toEqual([{ path: 'tok_01kc000000e008000000000001', body: { compromised: true } }]);
  });

  it('sends a planned rotation without the compromised flag', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    server.use(
      http.get('*/api/v1/tokens', () => HttpResponse.json({ ok: true, data: { items: [token()] } })),
      http.post('*/api/v1/tokens/:id/rotate', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ok: true, data: { token: token(), secret: ROTATED_SECRET } });
      }),
    );

    renderWithProviders(<TokensSection />);

    await user.click(await screen.findByRole('button', { name: 'rotate' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rotate' }));
    await screen.findByRole('dialog', { name: 'Copy your new token' });
    expect(bodies).toEqual([{}]);
  });

  it('asks for a fresh sign-in when create or rotate needs recent authentication', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('*/api/v1/tokens', () => HttpResponse.json({ ok: true, data: { items: [token()] } })),
      http.post('*/api/v1/tokens', () => problem('recent_auth_required')),
      http.post('*/api/v1/tokens/:id/rotate', () => problem('recent_auth_required')),
    );

    renderWithProviders(<TokensSection />);

    await user.type(await screen.findByLabelText('token name'), 'Stale session');
    await user.click(screen.getByRole('button', { name: 'create token' }));
    expect(await screen.findByText(/sign in again to create or rotate a token/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'rotate' }));
    const confirm = await screen.findByRole('dialog', { name: 'Rotate this token?' });
    await user.click(within(confirm).getByRole('button', { name: 'Rotate' }));
    expect(await within(confirm).findByText(/sign in again to create or rotate a token/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Copy your new token' })).not.toBeInTheDocument();
  });

  it('revokes a token only after the confirmation', async () => {
    const user = userEvent.setup();
    const revoked: string[] = [];
    let items = [token()];
    server.use(
      http.get('*/api/v1/tokens', () => HttpResponse.json({ ok: true, data: { items } })),
      http.post('*/api/v1/tokens/:id/revoke', ({ params }) => {
        revoked.push(String(params.id));
        items = [token({ revokedAt: '2026-12-19T10:00:00.000Z' })];
        return HttpResponse.json({ ok: true, data: { token: items[0] } });
      }),
    );

    renderWithProviders(<TokensSection />);

    await user.click(await screen.findByRole('button', { name: 'revoke' }));
    const first = await screen.findByRole('dialog', { name: 'Revoke this token?' });
    expect(within(first).getByText(/Laptop agent.*lose access immediately/)).toBeInTheDocument();
    await user.click(within(first).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(revoked).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'revoke' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke token' }));
    expect(await screen.findByText('revoked')).toBeInTheDocument();
    expect(revoked).toEqual(['tok_01kc000000e008000000000001']);
  });

  it.each(['not_found', 'unavailable'] as const)('stays hidden when token management answers %s', async (code) => {
    server.use(http.get('*/api/v1/tokens', () => problem(code)));

    const { queryClient } = renderWithProviders(<TokensSection />);

    await waitFor(() => expect(queryClient.getQueryState(tokensScopes.lists())?.status).toBe('error'));
    expect(screen.queryByText('API tokens')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'create token' })).not.toBeInTheDocument();
  });

  it('shows the error instead of hiding when the list fails for another reason', async () => {
    server.use(http.get('*/api/v1/tokens', () => problem('internal')));

    renderWithProviders(<TokensSection />);

    expect(await screen.findByText('API tokens')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
