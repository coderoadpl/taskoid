import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppShell } from './AppShell.js';
import { EpicsEntry, Sidebar, SidebarItem } from './Sidebar.js';
import { TopBar } from './TopBar.js';

const sidebar = (
  <Sidebar header={<span>workspace</span>} footer={<SidebarItem href="/settings" label="Settings" />}>
    <SidebarItem href="/tasks" label="Tasks" aria-current="page" />
  </Sidebar>
);

const hashSidebar = (
  <Sidebar header={<span>workspace</span>} footer={null}>
    <SidebarItem href="#tasks" label="Tasks" aria-current="page" />
  </Sidebar>
);

const viewport = (initiallyDesktop: boolean) => {
  let matches = initiallyDesktop;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matches;
    },
    media: query,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    resize: (desktop: boolean) => {
      matches = desktop;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
};

afterEach(() => vi.unstubAllGlobals());

const renderShell = (props: Partial<Parameters<typeof AppShell>[0]> = {}) =>
  render(
    <AppShell sidebar={sidebar} topBar={<TopBar crumbs={['Acme']} />} location="/tasks" {...props}>
      <p>page content</p>
    </AppShell>,
  );

describe('AppShell', () => {
  it('puts the sidebar header and footer inside the sidebar focus region, so F6 counts them as the sidebar', () => {
    render(
      <Sidebar header={<button type="button">Acme workspace</button>} footer={<SidebarItem href="/settings" label="Settings" />}>
        <SidebarItem href="/tasks" label="Tasks" />
      </Sidebar>,
    );
    for (const element of [screen.getByRole('button', { name: 'Acme workspace' }), screen.getByRole('link', { name: 'Tasks' }), screen.getByRole('link', { name: 'Settings' })]) {
      expect(element.closest('[data-focus-region]')?.getAttribute('data-focus-region')).toBe('sidebar');
    }
  });

  it('opens and dismisses the mobile display controls without showing the drawer', async () => {
    viewport(false);
    renderShell();
    const button = screen.getByRole('button', { name: 'Display' });
    await userEvent.click(button);
    expect(await screen.findByRole('group', { name: 'Density' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Language' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Density' })).not.toBeInTheDocument());
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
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
    expect(document.head.textContent).toContain('--taskoid-sidebar-width:280px');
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

  it('closes the drawer when a link to the current location is chosen', async () => {
    render(
      <AppShell sidebar={hashSidebar} topBar={<TopBar crumbs={['Acme']} />} location="/tasks">
        <p>page content</p>
      </AppShell>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
    const drawer = await screen.findByRole('presentation');
    await userEvent.click(within(drawer).getByRole('link', { name: 'Tasks' }));

    await waitFor(() => expect(screen.queryByRole('presentation')).not.toBeInTheDocument());
  });

  it('keeps the drawer open on a click that is not a link', async () => {
    renderShell();

    await userEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
    const drawer = await screen.findByRole('presentation');
    await userEvent.click(within(drawer).getByText('workspace'));

    expect(screen.getByRole('presentation')).toBeInTheDocument();
  });

  it('drops the phone drawer and its modal once the viewport reaches desktop width', async () => {
    const screenSize = viewport(false);
    renderShell();

    await userEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
    expect(await screen.findByRole('presentation')).toBeInTheDocument();

    screenSize.resize(true);

    await waitFor(() => expect(screen.queryByRole('presentation')).not.toBeInTheDocument());
    expect(document.body.style.overflow).not.toBe('hidden');
  });
});

describe('EpicsEntry', () => {
  it('renders the Epics item without a count while the count is unknown', () => {
    render(<EpicsEntry href="/app/epics" />);
    const link = screen.getByRole('link', { name: 'Epics' });
    expect(link).toHaveAttribute('href', '/app/epics');
  });

  it('renders the open-epic count with an accessible label', () => {
    render(<EpicsEntry href="/app/epics" openCount={3} />);

    const link = screen.getByRole('link', { name: /^Epics/ });
    expect(link).toHaveTextContent('Epics3');
    expect(screen.getByLabelText('Open epics: 3')).toHaveTextContent('3');
  });
});
