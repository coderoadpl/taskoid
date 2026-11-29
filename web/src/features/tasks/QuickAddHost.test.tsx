import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { useQuickAddRequest } from './quick-add-context.js';
import { QuickAdd } from './QuickAdd.js';
import { QuickAddHost } from './QuickAddHost.js';

const viewport = (desktop: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({
  matches: desktop, media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
}));
afterEach(() => vi.unstubAllGlobals());

const Fab = () => {
  const request = useQuickAddRequest();
  return <button type="button" onClick={() => request('sheet')}>Fab</button>;
};

const renderHost = (withInline: boolean) => {
  server.use(http.post('/api/v1/tasks/quick', () => HttpResponse.json({ ok: false }, { status: 500 })));
  return renderWithProviders(
    <QuickAddHost defaults={{}}>
      <input aria-label="Search" />
      <Fab />
      {withInline ? <QuickAdd /> : null}
    </QuickAddHost>,
  );
};

describe('QuickAddHost', () => {
  it('opens the bottom sheet from the FAB on a phone, even with a list editor on the page', async () => {
    viewport(false);
    renderHost(true);
    await userEvent.click(screen.getByRole('button', { name: 'Fab' }));
    const sheet = await screen.findByRole('dialog', { name: 'Quick add' });
    expect(within(sheet).getByLabelText('New task title')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('answers q with a dialog where no list editor is mounted, and ignores q typed into a field', async () => {
    viewport(true);
    renderHost(false);
    await userEvent.click(screen.getByLabelText('Search'));
    await userEvent.keyboard('q');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Search')).toHaveValue('q');

    await userEvent.click(document.body);
    await userEvent.keyboard('q');
    const dialog = await screen.findByRole('dialog', { name: 'Quick add' });
    expect(within(dialog).getByLabelText('New task title')).toHaveValue('');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
