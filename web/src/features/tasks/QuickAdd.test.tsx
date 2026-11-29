import { projectListItemToWire, sectionToWire, taskToWire } from '@taskoid/contract';
import { projectSchema, type QuickAddDirectory } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { previewFor, refuseQuickAdd } from './quick-add.fixture.js';
import { QuickAdd, QuickAddEditor } from './QuickAdd.js';

const project = (id: string, key: string, name: string, color: string, isInbox = false) => projectSchema.parse({
  tenantId: 't1', id, parentId: null, key, name, color, description: '', icon: null, sensitivity: 'normal', estimateScheme: 'count', isInbox, version: 1,
  archivedAt: null, deletedAt: null, createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z',
});
const inbox = project('019b0000-0000-7000-8000-000000000010', 'INB', 'Inbox', 'gray', true);
const kamper = project('019b0000-0000-7000-8000-000000000011', 'KAM', 'Kamper', 'orange');
const directory: QuickAddDirectory = {
  projects: [inbox, kamper].map(({ id, key, name, isInbox }) => ({ id, key, name, isInbox })), sections: [], labels: [], actors: [],
};
const kamperId = projectListItemToWire({ ...kamper, openTaskCount: 0 }).id;
const route = sectionToWire({
  id: '019b0000-0000-7000-8000-000000000021', tenantId: 't1', projectId: kamper.id, name: 'Trasa: Bałkany', rank: 'V',
  archivedAt: null, deletedAt: null, createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z', version: 1,
});

const bodySchema = z.object({ text: z.string(), mode: z.enum(['preview', 'create']), referenceInstant: z.string(), acceptOneOff: z.boolean().optional() }).loose();
type Body = z.infer<typeof bodySchema>;


const serve = (onCreate: (body: Body) => Response | undefined = () => undefined) => {
  const creates: Body[] = [];
  server.use(
    http.get('/api/v1/sections', ({ request }) => HttpResponse.json({ ok: true, data: {
      items: new URL(request.url).searchParams.get('projectId') === kamperId ? [route] : [], nextCursor: null,
    } })),
    http.get('/api/v1/projects', () => HttpResponse.json({ ok: true, data: { items: [inbox, kamper].map((entry) => projectListItemToWire({ ...entry, openTaskCount: 0 })), nextCursor: null } })),
    http.post('/api/v1/tasks/quick', async ({ request }) => {
      const body = bodySchema.parse(await request.json());
      const preview = previewFor(body.text, directory, body.referenceInstant);
      if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview } });
      creates.push(body);
      return onCreate(body) ?? HttpResponse.json({ ok: true, data: { mode: 'create', task: taskToWire(taskFixture({ title: preview.task.title })), preview } });
    }),
  );
  return creates;
};

const field = () => screen.getByLabelText('New task title');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-11-29T17:30:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('QuickAddEditor', () => {
  it('highlights the tokens as they are typed and previews due, project and priority as chips', async () => {
    serve();
    renderWithProviders(<QuickAddEditor onClose={() => undefined} />);
    await userEvent.type(field(), 'Kupić uszczelkę jutro o 10 #Kamper p2');

    const marks = screen.getByTestId('quick-add-mirror').querySelectorAll('mark');
    expect([...marks].map((mark) => [mark.textContent, mark.dataset['tone']])).toEqual([['jutro o 10', 'time'], ['#Kamper', 'name'], ['p2', 'priority']]);
    const chips = screen.getByRole('group', { name: 'Recognized details' });
    expect(within(chips).getByText('Tomorrow 10:00')).toBeInTheDocument();
    expect(within(chips).getByText('Kamper')).toBeInTheDocument();
    expect(within(chips).getByText('P2')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose project and section' })).toHaveTextContent('Kamper'));
  });

  it('lets a duplicate warning drop its token but keeps an unparsed date as a note without a remove button', async () => {
    serve();
    renderWithProviders(<QuickAddEditor onClose={() => undefined} />);
    await userEvent.type(field(), 'Raport p1 p2');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Ignored: p2' }));
    expect(field()).toHaveValue('Raport p1');
    await userEvent.clear(field());
    await userEvent.type(field(), 'Raport {{kiedyś} assign:nikt');
    expect(await screen.findByText('Date not recognized: {kiedyś}')).toBeInTheDocument();
    expect(screen.getByText('Assignee not recognized: assign:nikt')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove (Date|Assignee) not recognized/u })).not.toBeInTheDocument();
  });

  it('shows the time of a due and a deadline more than a day out', async () => {
    serve();
    renderWithProviders(<QuickAddEditor onClose={() => undefined} />);
    await userEvent.type(field(), 'Raport w piątek o 14:30 {{3 grudnia o 9}');
    const chips = screen.getByRole('group', { name: 'Recognized details' });
    expect(within(chips).getByText('Fri 4 Dec 14:30')).toBeInTheDocument();
    expect(within(chips).getByText('Thu 3 Dec 09:00')).toBeInTheDocument();
  });

  it('drops a token from the text when its chip is removed', async () => {
    serve();
    renderWithProviders(<QuickAddEditor onClose={() => undefined} />);
    await userEvent.type(field(), 'Kupić uszczelkę jutro o 10 #Kamper p2');
    await userEvent.click(screen.getByRole('button', { name: 'Remove P2' }));
    expect(field()).toHaveValue('Kupić uszczelkę jutro o 10 #Kamper');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Tomorrow 10:00' }));
    expect(field()).toHaveValue('Kupić uszczelkę #Kamper');
  });

  it('keeps an unrecognized recurrence in the title and creates it only after the one-off is confirmed', async () => {
    const creates = serve((body) => body.acceptOneOff === true ? undefined
      : refuseQuickAdd([{ code: 'recurrence_not_recognized', start: 10, end: 36, text: 'co drugi czwartek miesiąca' }]));
    renderWithProviders(<QuickAddEditor onClose={() => undefined} />);
    await userEvent.type(field(), 'Spotkanie co drugi czwartek miesiąca');
    expect(screen.getByText('Repeat not recognized')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Repeat not recognized' })).not.toBeInTheDocument();
    expect(screen.getByTestId('quick-add-mirror').querySelector('mark[data-tone="warn"]')).toHaveTextContent('co drugi czwartek miesiąca');

    await userEvent.keyboard('{Enter}');
    await userEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.click(field());
    await userEvent.keyboard('{Enter}');
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Add this as a one-off task?');
    expect(within(notice).getByRole('button', { name: 'Add once' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(field()).toHaveValue(''));
    expect(creates.map((body) => [body.text, body.acceptOneOff])).toEqual([
      ['Spotkanie co drugi czwartek miesiąca', false],
      ['Spotkanie co drugi czwartek miesiąca', false],
      ['Spotkanie co drugi czwartek miesiąca', true],
    ]);
  });

  it('keeps a draft typed while a create is in flight and never sends it twice', async () => {
    let release: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    const creates = serve(() => undefined);
    server.use(http.post('/api/v1/tasks/quick', async ({ request }) => {
      const body = bodySchema.parse(await request.json());
      const preview = previewFor(body.text, directory, body.referenceInstant);
      if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview } });
      creates.push(body);
      await answered;
      return HttpResponse.json({ ok: true, data: { mode: 'create', task: taskToWire(taskFixture({ title: preview.task.title })), preview } });
    }));
    renderWithProviders(<QuickAddEditor onClose={() => undefined} />);
    await userEvent.type(field(), 'Mleko{Enter}');
    await waitFor(() => expect(creates).toHaveLength(1));
    await userEvent.type(field(), ' i chleb');
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add task' })).toBeEnabled());
    expect(field()).toHaveValue('Mleko i chleb');
    expect(creates.map((body) => body.text)).toEqual(['Mleko']);
  });

  it('sends one create when an edit and a second Enter land before React renders the first save as pending', async () => {
    let release: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    const creates: Body[] = [];
    serve();
    server.use(http.post('/api/v1/tasks/quick', async ({ request }) => {
      const body = bodySchema.parse(await request.json());
      const preview = previewFor(body.text, directory, body.referenceInstant);
      if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview } });
      creates.push(body);
      await answered;
      return HttpResponse.json({ ok: true, data: { mode: 'create', task: taskToWire(taskFixture({ title: preview.task.title })), preview } });
    }));
    renderWithProviders(<QuickAddEditor onClose={() => undefined} />);
    await userEvent.type(field(), 'Mleko');
    act(() => {
      fireEvent.keyDown(field(), { key: 'Enter' });
      fireEvent.change(field(), { target: { value: 'Mleko i chleb' } });
      fireEvent.keyDown(field(), { key: 'Enter' });
    });
    await waitFor(() => expect(creates).toHaveLength(1));
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add task' })).toBeEnabled());
    expect(field()).toHaveValue('Mleko i chleb');
    expect(creates.map((body) => body.text)).toEqual(['Mleko']);

    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(creates.map((body) => body.text)).toEqual(['Mleko', 'Mleko i chleb']));
  });

  it('warns about an unknown name and refuses to create it instead of offering a one-off', async () => {
    const creates = serve(() => refuseQuickAdd([{ code: 'unknown_name', start: 5, end: 11, text: '#Garaż' }]));
    renderWithProviders(<QuickAddEditor onClose={() => undefined} />);
    await userEvent.type(field(), 'Olej #Garaż');
    expect(await screen.findByText('#Garaż not found')).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('quick add never creates projects');
    expect(screen.queryByRole('button', { name: 'Add once' })).not.toBeInTheDocument();
    expect(creates).toHaveLength(1);
    expect(field()).toHaveValue('Olej #Garaż');
  });

  it('closes on Escape, never submits a blank text and inserts picker tokens', async () => {
    const creates = serve();
    const onClose = vi.fn();
    renderWithProviders(<QuickAddEditor onClose={onClose} />);
    expect(field()).toHaveFocus();
    await userEvent.keyboard('   {Enter}');
    expect(creates).toEqual([]);
    await userEvent.clear(field());
    await userEvent.type(field(), 'Raport');
    await userEvent.click(screen.getByRole('button', { name: 'Labels' }));
    expect(field()).toHaveValue('Raport @');
    expect(field()).toHaveFocus();
    expect(field()).toHaveProperty('selectionStart', 'Raport @'.length);
    await userEvent.keyboard('dom');
    expect(field()).toHaveValue('Raport @dom');
    await userEvent.click(screen.getByRole('button', { name: 'Remove dom' }));
    expect(field()).toHaveValue('Raport');
    await userEvent.click(screen.getByRole('button', { name: 'Labels' }));
    await userEvent.click(screen.getByRole('button', { name: 'Deadline' }));
    expect(field()).toHaveValue('Raport @ {}');
    expect(field()).toHaveProperty('selectionStart', 'Raport @ {'.length);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('sends the picked project as the default destination and starts on the list default', async () => {
    const creates = serve();
    renderWithProviders(<QuickAddEditor defaults={{ projectId: kamperId }} onClose={() => undefined} />);
    expect(await screen.findByRole('button', { name: 'Choose project and section' })).toHaveTextContent('Kamper');
    await userEvent.click(screen.getByRole('button', { name: 'Choose project and section' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Inbox' }));
    expect(screen.getByRole('button', { name: 'Choose project and section' })).toHaveTextContent('Inbox');
    await userEvent.type(field(), 'Mleko{Enter}');
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]).not.toHaveProperty('projectId');

    await userEvent.click(screen.getByRole('button', { name: 'Choose project and section' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Kamper' }));
    await userEvent.type(field(), 'Olej{Enter}');
    await waitFor(() => expect(creates).toHaveLength(2));
    expect(creates[1]).toMatchObject({ text: 'Olej', projectId: kamperId, timezone: expect.any(String), locale: 'en' });

    await userEvent.click(screen.getByRole('button', { name: 'Choose project and section' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Trasa: Bałkany' }));
    expect(screen.getByRole('button', { name: 'Choose project and section' })).toHaveTextContent('Kamper / Trasa: Bałkany');
    await userEvent.type(field(), 'Winiety #Kamper');
    await userEvent.click(screen.getByRole('button', { name: 'Choose project and section' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Trasa: Bałkany' }));
    expect(field()).toHaveValue('Winiety');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(creates).toHaveLength(3));
    expect(creates[2]).toMatchObject({ text: 'Winiety', projectId: kamperId, sectionId: route.id });
  });

  it('points the footer and its menu at a typed project, and drops a picked section once a section is typed', async () => {
    const creates = serve();
    renderWithProviders(<QuickAddEditor onClose={() => undefined} />);
    const footer = () => screen.getByRole('button', { name: 'Choose project and section' });
    expect(await screen.findByRole('button', { name: 'Choose project and section' })).toHaveTextContent('Inbox');

    await userEvent.type(field(), 'Olej #Kamper');
    await waitFor(() => expect(footer()).toHaveTextContent('Kamper'));
    await userEvent.click(footer());
    expect(screen.getByRole('menuitem', { name: 'Kamper' })).toHaveClass('Mui-selected');
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Trasa: Bałkany' }));
    expect(field()).toHaveValue('Olej');
    expect(field()).toHaveFocus();
    expect(footer()).toHaveTextContent('Kamper / Trasa: Bałkany');

    await userEvent.type(field(), ' /Serwis');
    expect(footer()).toHaveTextContent('Kamper');
    expect(footer()).not.toHaveTextContent('Trasa');
    await userEvent.clear(field());
    await userEvent.type(field(), 'Olej{Enter}');
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]).toMatchObject({ text: 'Olej', projectId: kamperId, sectionId: route.id });
  });
});

describe('QuickAdd', () => {
  it('dismisses a one-off notice on Escape from its button and closes on the next Escape', async () => {
    serve(() => refuseQuickAdd([{ code: 'recurrence_recognized', start: 5, end: 14, text: 'every day' }]));
    renderWithProviders(<QuickAdd />);
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    await userEvent.type(field(), 'Yoga every day{Enter}');
    expect(within(await screen.findByRole('alert')).getByRole('button', { name: 'Add once' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue('Yoga every day');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByLabelText('New task title')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add task' })).toHaveFocus();
  });


  it('adds to an epic under the row label the epic page gives it', async () => {
    const creates = serve();
    renderWithProviders(<QuickAdd defaults={{ projectId: kamperId, epicId: 'epc_launch' }} label="Add task to this epic" />);
    await userEvent.click(screen.getByRole('button', { name: 'Add task to this epic' }));
    await userEvent.type(field(), 'Order parts tomorrow p2{Enter}');
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]).toMatchObject({ text: 'Order parts tomorrow p2', projectId: kamperId, epicId: 'epc_launch' });
  });

  it('opens from its add row and returns focus to it when closed', async () => {
    serve();
    renderWithProviders(<QuickAdd />);
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    expect(field()).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Add task' })).toHaveFocus();
  });
});
