import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import type { OAuthGrantWire } from '@taskoid/contract';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { ConnectedAppsSection } from './ConnectedAppsSection.js';

const grant = (over: Partial<OAuthGrantWire>): OAuthGrantWire => ({
  id: '00000000-0000-4000-8000-00000000a001',
  clientId: 'taskoid-cli',
  clientName: 'Taskoid CLI',
  scopes: ['tasks:read', 'tasks:update'],
  resource: 'api',
  status: 'active',
  createdAt: '2026-12-01T00:00:00.000Z',
  lastUsedAt: null,
  expiresAt: '2027-03-01T00:00:00.000Z',
  revokedAt: null,
  ...over,
});

describe('ConnectedAppsSection', () => {
  it('stays hidden while the OAuth server answers 404', async () => {
    let asked = false;
    server.use(http.get('*/api/v1/oauth-grants', () => {
      asked = true;
      return HttpResponse.json({ type: 'about:blank', title: 'Not found', status: 404, code: 'not_found', detail: 'Not found', instance: '/api/v1/oauth-grants', requestId: 'r' }, {
        status: 404, headers: { 'content-type': 'application/problem+json' },
      });
    }));

    const { container } = renderWithProviders(<ConnectedAppsSection />);

    await waitFor(() => expect(asked).toBe(true));
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(/connected apps/i)).not.toBeInTheDocument();
  });

  it('lists active and revoked grants with their scopes and dates', async () => {
    server.use(http.get('*/api/v1/oauth-grants', () => HttpResponse.json({
      ok: true,
      data: { items: [grant({}), grant({ id: '00000000-0000-4000-8000-00000000a002', clientId: 'taskoid-apple', clientName: 'Taskoid for Apple', status: 'revoked', revokedAt: '2026-12-10T00:00:00.000Z' })] },
    })));

    renderWithProviders(<ConnectedAppsSection />);

    expect(await screen.findByRole('heading', { name: /connected apps/i })).toBeInTheDocument();
    expect(screen.getByText('Taskoid CLI')).toBeInTheDocument();
    expect(screen.getByText('taskoid-apple')).toBeInTheDocument();
    expect(screen.getByText('revoked')).toBeInTheDocument();
    expect(screen.getAllByText(/tasks:read tasks:update · connected .* · expires /)).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /revoke access/i })).toHaveLength(1);
  });

  it('revokes a grant behind an inline confirmation and refreshes the list', async () => {
    let revoked = false;
    const deleted: string[] = [];
    server.use(
      http.get('*/api/v1/oauth-grants', () => HttpResponse.json({
        ok: true, data: { items: [grant(revoked ? { status: 'revoked', revokedAt: '2026-12-19T10:00:00.000Z' } : {})] },
      })),
      http.delete('*/api/v1/oauth-grants/:id', ({ params }) => {
        deleted.push(String(params.id));
        revoked = true;
        return HttpResponse.json({ ok: true, data: { grant: grant({ status: 'revoked', revokedAt: '2026-12-19T10:00:00.000Z' }) } });
      }),
    );

    renderWithProviders(<ConnectedAppsSection />);

    await userEvent.click(await screen.findByRole('button', { name: /revoke access/i }));
    expect(deleted).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: /confirm revoke/i }));

    expect(await screen.findByText('revoked')).toBeInTheDocument();
    expect(deleted).toEqual(['00000000-0000-4000-8000-00000000a001']);
    expect(screen.queryByRole('button', { name: /revoke access/i })).not.toBeInTheDocument();
  });
});
