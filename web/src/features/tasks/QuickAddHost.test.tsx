import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ShortcutLayerFixture } from '../../components/ui/shortcut-layer.fixture.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { previewFor, refuseQuickAdd } from './quick-add.fixture.js';
import { useQuickAddPage, useQuickAddRequest } from './quick-add-context.js';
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
    <ShortcutLayerFixture><QuickAddHost>
      <input aria-label="Search" />
      <Fab />
      {withInline ? <QuickAdd /> : null}
    </QuickAddHost></ShortcutLayerFixture>,
  );
};

const refuseAsOneOff = () => server.use(http.post('/api/v1/tasks/quick', async ({ request }) => {
  const body = z.object({ text: z.string(), mode: z.string() }).loose().parse(await request.json());
  if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
  return refuseQuickAdd([{ code: 'recurrence_recognized', start: 5, end: 15, text: 'every day' }]);
}));

describe('QuickAddHost', () => {
  it.each([
    ['dialog', true, 'q'],
    ['sheet', false, 'Fab'],
  ] as const)('keeps the %s and its text when Escape only dismisses a one-off notice', async (_surface, desktop, opener) => {
    viewport(desktop);
    renderHost(false);
    refuseAsOneOff();
    if (opener === 'q') await userEvent.keyboard('q');
    else await userEvent.click(screen.getByRole('button', { name: 'Fab' }));
    const surface = await screen.findByRole('dialog', { name: 'Quick add' });
    const field = within(surface).getByLabelText('New task title');
    await userEvent.type(field, 'Yoga every day{Enter}');

    expect(within(await within(surface).findByRole('alert')).getByRole('button', { name: 'Add once' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(within(surface).queryByRole('alert')).not.toBeInTheDocument();
    expect(field).toHaveFocus();
    expect(screen.getByRole('dialog', { name: 'Quick add' })).toBeInTheDocument();

    await userEvent.keyboard('{Enter}');
    await within(surface).findByRole('alert');
    await userEvent.click(field);
    await userEvent.keyboard('{Escape}');
    expect(within(surface).queryByRole('alert')).not.toBeInTheDocument();
    expect(field).toHaveValue('Yoga every day');
    expect(screen.getByRole('dialog', { name: 'Quick add' })).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('opens the bottom sheet from the FAB on a phone, even with a list editor on the page', async () => {
    viewport(false);
    renderHost(true);
    await userEvent.click(screen.getByRole('button', { name: 'Fab' }));
    const sheet = await screen.findByRole('dialog', { name: 'Quick add' });
    expect(within(sheet).getByLabelText('New task title')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('gives the sheet the defaults of the page list editor, else the route project', async () => {
    viewport(false);
    const sent: unknown[] = [];
    server.use(http.post('/api/v1/tasks/quick', async ({ request }) => {
      const body = z.object({ text: z.string(), mode: z.string() }).loose().parse(await request.json());
      if (body.mode === 'create') sent.push(body);
      return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
    }));
    const page = (inline: ReactNode) => (
      <ShortcutLayerFixture><QuickAddHost projectId="prj_route">
        <Fab />
        {inline}
      </QuickAddHost></ShortcutLayerFixture>
    );
    const addFromSheet = async (text: string) => {
      await userEvent.click(screen.getByRole('button', { name: 'Fab' }));
      const sheet = await screen.findByRole('dialog', { name: 'Quick add' });
      await userEvent.type(within(sheet).getByLabelText('New task title'), `${text}{Enter}`);
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    };

    const { queryClient, rerender: rerenderBare } = renderWithProviders(page(<QuickAdd defaultDue="today" />));
    const rerender = (ui: ReactNode) => rerenderBare(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
    await addFromSheet('Call');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent.at(-1)).toMatchObject({ text: 'Call today' });

    rerender(page(<QuickAdd defaults={{ projectId: 'prj_epic', epicId: 'epc_launch' }} />));
    await addFromSheet('Order parts');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(-1)).toMatchObject({ text: 'Order parts', projectId: 'prj_epic', epicId: 'epc_launch' });

    rerender(page(null));
    await addFromSheet('Plain');
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.at(-1)).toMatchObject({ text: 'Plain', projectId: 'prj_route' });
    expect(sent.at(-1)).not.toHaveProperty('epicId');
  });

  it('keeps the context of the page a draft was opened on after a navigation, while that page may still settle', async () => {
    viewport(false);
    const sent: unknown[] = [];
    server.use(http.post('/api/v1/tasks/quick', async ({ request }) => {
      const body = z.object({ text: z.string(), mode: z.string() }).loose().parse(await request.json());
      if (body.mode === 'create') sent.push(body);
      return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
    }));
    const EpicPage = ({ epicId }: { epicId?: string }) => {
      useQuickAddPage({ projectId: 'prj_epic', epicId }, undefined);
      return null;
    };
    const page = (location: string, content: ReactNode) => (
      <ShortcutLayerFixture><QuickAddHost projectId="prj_route" location={location}>
        <Fab />
        {content}
      </QuickAddHost></ShortcutLayerFixture>
    );
    const { queryClient, rerender: rerenderBare } = renderWithProviders(<></>);
    const rerender = (ui: ReactNode) => rerenderBare(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
    rerender(page('/app/tasks?epic=E-1', <EpicPage />));

    await userEvent.click(screen.getByRole('button', { name: 'Fab' }));
    const sheet = await screen.findByRole('dialog', { name: 'Quick add' });
    rerender(page('/app/tasks?epic=E-1', <EpicPage epicId="epc_settled" />));
    await userEvent.type(within(sheet).getByLabelText('New task title'), 'Settled{Enter}');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent.at(-1)).toMatchObject({ text: 'Settled', projectId: 'prj_epic', epicId: 'epc_settled' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    rerender(page('/app/tasks', null));
    await userEvent.click(screen.getByRole('button', { name: 'Fab' }));
    const draft = within(await screen.findByRole('dialog', { name: 'Quick add' })).getByLabelText('New task title');
    await userEvent.type(draft, 'Drafted');
    rerender(page('/app/tasks?epic=E-1', <EpicPage epicId="epc_other" />));
    await userEvent.type(draft, '{Enter}');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(-1)).toMatchObject({ text: 'Drafted', projectId: 'prj_route' });
    expect(sent.at(-1)).not.toHaveProperty('epicId');
  });

  it('takes the next title after a save from the page shown now, not from the epic page the dialog was opened on (#30)', async () => {
    viewport(true);
    const sent: unknown[] = [];
    server.use(http.post('/api/v1/tasks/quick', async ({ request }) => {
      const body = z.object({ text: z.string(), mode: z.string() }).loose().parse(await request.json());
      if (body.mode === 'create') sent.push(body);
      return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
    }));
    const EpicPage = () => {
      useQuickAddPage({ projectId: 'prj_epic', epicId: 'epc_open' }, undefined);
      return null;
    };
    const page = (location: string, content: ReactNode) => (
      <ShortcutLayerFixture><QuickAddHost projectId="prj_route" location={location}>
        {content}
      </QuickAddHost></ShortcutLayerFixture>
    );
    const { queryClient, rerender: rerenderBare } = renderWithProviders(<></>);
    const rerender = (ui: ReactNode) => rerenderBare(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
    rerender(page('/app/tasks?epic=E-1', <EpicPage />));

    await userEvent.keyboard('q');
    const field = within(await screen.findByRole('dialog', { name: 'Quick add' })).getByLabelText('New task title');
    await userEvent.type(field, 'First');
    rerender(page('/app/tasks', null));
    await userEvent.type(field, '{Enter}');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent.at(-1)).toMatchObject({ text: 'First', projectId: 'prj_epic', epicId: 'epc_open' });
    await waitFor(() => expect(field).toHaveValue(''));

    await userEvent.type(field, 'Second{Enter}');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(-1)).toMatchObject({ text: 'Second', projectId: 'prj_route' });
    expect(sent.at(-1)).not.toHaveProperty('epicId');
  });

  it('stays closed when a save lands after the dialog was closed', async () => {
    viewport(true);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent: unknown[] = [];
    server.use(http.post('/api/v1/tasks/quick', async ({ request }) => {
      const body = z.object({ text: z.string(), mode: z.string() }).loose().parse(await request.json());
      if (body.mode === 'create') {
        sent.push(body);
        await held;
      }
      return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
    }));
    renderWithProviders(<ShortcutLayerFixture><QuickAddHost><Fab /></QuickAddHost></ShortcutLayerFixture>);

    await userEvent.keyboard('q');
    const dialog = await screen.findByRole('dialog', { name: 'Quick add' });
    await userEvent.type(within(dialog).getByLabelText('New task title'), 'Late{Enter}');
    await waitFor(() => expect(sent).toHaveLength(1));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps a newer draft on the page it was opened on when an earlier save lands late', async () => {
    viewport(true);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent: unknown[] = [];
    server.use(http.post('/api/v1/tasks/quick', async ({ request }) => {
      const body = z.object({ text: z.string(), mode: z.string() }).loose().parse(await request.json());
      if (body.mode === 'create') {
        sent.push(body);
        if (sent.length === 1) await held;
      }
      return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
    }));
    const EpicPage = () => {
      useQuickAddPage({ projectId: 'prj_epic', epicId: 'epc_open' }, undefined);
      return null;
    };
    const page = (location: string, content: ReactNode) => (
      <ShortcutLayerFixture><QuickAddHost projectId="prj_route" location={location}>
        {content}
      </QuickAddHost></ShortcutLayerFixture>
    );
    const { queryClient, rerender: rerenderBare } = renderWithProviders(<></>);
    const rerender = (ui: ReactNode) => rerenderBare(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
    rerender(page('/app/tasks?epic=E-1', <EpicPage />));

    await userEvent.keyboard('q');
    await userEvent.type(within(await screen.findByRole('dialog', { name: 'Quick add' })).getByLabelText('New task title'), 'Late{Enter}');
    await waitFor(() => expect(sent).toHaveLength(1));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await userEvent.keyboard('q');
    const field = within(await screen.findByRole('dialog', { name: 'Quick add' })).getByLabelText('New task title');
    await userEvent.type(field, 'Newer');
    rerender(page('/app/tasks', null));
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await userEvent.type(field, '{Enter}');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(-1)).toMatchObject({ text: 'Newer', projectId: 'prj_epic', epicId: 'epc_open' });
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
