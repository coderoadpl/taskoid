import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { AppShell } from './AppShell.js';
import { Sidebar, SidebarItem } from './Sidebar.js';
import { TopBar } from './TopBar.js';

const sidebar = (
  <Sidebar header={<span>workspace</span>} footer={<SidebarItem href="/settings" label="Settings" />}>
    <SidebarItem href="/tasks" label="Tasks" aria-current="page" />
  </Sidebar>
);

const renderShell = (props: Partial<Parameters<typeof AppShell>[0]> = {}) =>
  render(
    <AppShell sidebar={sidebar} topBar={<TopBar crumbs={['Acme']} />} location="/tasks" {...props}>
      <p>page content</p>
    </AppShell>,
  );

describe('AppShell', () => {
  it('renders the sidebar, the top bar and the page content', () => {
    renderShell({ fab: <button type="button">fab</button> });

    expect(screen.getByRole('navigation', { name: 'Main' })).toContainElement(
      screen.getByRole('link', { name: 'Tasks' }),
    );
    expect(screen.getByRole('navigation', { name: 'Workspace' })).toContainElement(
      screen.getByRole('link', { name: 'Settings' }),
    );
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('Acme');
    expect(screen.getByRole('main')).toHaveTextContent('page content');
    expect(screen.getByRole('button', { name: 'fab' })).toBeInTheDocument();
    expect(screen.getByTestId('build-stamp')).toBeInTheDocument();
  });

  it('keeps a non-happy state inside the reading column', () => {
    renderShell({ state: { kind: 'loading', label: 'reading the ledger…' } });

    expect(screen.getByTestId('app-shell-status')).toHaveStyle({ maxWidth: '800px' });
    expect(screen.getByText('reading the ledger…')).toBeInTheDocument();
    expect(screen.queryByText('page content')).not.toBeInTheDocument();
    expect(screen.getByTestId('build-stamp')).toBeInTheDocument();
  });

  it('opens the temporary drawer from the mobile bar and closes it on navigation', async () => {
    const view = renderShell();

    await userEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
    const drawer = await screen.findByRole('presentation');
    expect(within(drawer).getByRole('link', { name: 'Tasks' })).toBeInTheDocument();

    view.rerender(
      <AppShell sidebar={sidebar} topBar={<TopBar crumbs={['Acme']} />} location="/board">
        <p>page content</p>
      </AppShell>,
    );

    await waitFor(() => expect(screen.queryByRole('presentation')).not.toBeInTheDocument());
  });
});
