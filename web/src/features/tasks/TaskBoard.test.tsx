import { statusToWire, taskToWire, toProblem } from '@taskoid/contract';
import { defaultStatuses, encodePublicId, type Status } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { ShortcutLayerContext } from '../../components/ui/shortcut-context.js';
import { TaskInspectorContext } from '../../components/ui/task-inspector-context.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { UNDO_WINDOW_MS } from './index.web.js';
import { TaskBoard } from './TaskBoard.js';
import { defaultRenderEpic } from './task-rows.js';

const PROJECT = '018f1234-5678-7000-8000-000000000003';
const SCROLLBAR = 15;
const projectId = encodePublicId('prj', PROJECT) ?? '';
let next = 0;
const uuid = (n: number) => `018f1234-5678-7000-8000-${String(n).padStart(12, '0')}`;

const statuses: Status[] = defaultStatuses(PROJECT, 't1', '2026-11-29T00:00:00.000Z', () => uuid(9000 + ++next))
  .map((status) => (status.name === 'In progress' ? { ...status, wipLimit: 2 } : status));
const statusNamed = (name: string) => {
  const found = statuses.find((status) => status.name === name);
  if (found === undefined) throw new Error(name);
  return found;
};

type Wire = ReturnType<typeof taskToWire>;

const task = (n: number, title: string, status: string, rank: string, patch: Partial<Parameters<typeof taskFixture>[0]> = {}): Wire => {
  const found = statusNamed(status);
  return taskToWire(taskFixture({ id: uuid(n), title, ref: `TSK-${n}`, projectId: PROJECT, statusId: found.id, statusCategory: found.category, rank, ...patch }));
};

interface Patch { id: string; body: unknown; ifMatch: string | null }

const serve = (tasks: Wire[], answer: (patch: Patch, index: number) => Response | Promise<Response> = (patch, index) => {
  const current = tasks.find((candidate) => candidate.id === patch.id);
  return HttpResponse.json({ ok: true, data: { task: { ...current, version: index + 2 }, auditEventId: 'aud_01kc000000e0080000000000a1', ...(index === 0 ? { warnings: [{ code: 'wip_exceeded', statusId: encodePublicId('sts', statusNamed('Review').id), count: 1, limit: 1 }] } : {}) } });
}) => {
  const patches: Patch[] = [];
  server.use(
    http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: tasks, nextCursor: null } })),
    http.get('/api/v1/statuses', () => HttpResponse.json({ ok: true, data: { items: statuses.map(statusToWire), nextCursor: null } })),
    http.patch('/api/v1/tasks/:id', async ({ request, params }) => {
      const patch = { id: String(params['id']), body: await request.json(), ifMatch: request.headers.get('if-match') };
      patches.push(patch);
      return answer(patch, patches.length - 1);
    }),
  );
  return patches;
};

const column = (name: string) => screen.getByRole('region', { name });
const card = (title: string) => {
  const found = screen.getByText(title).closest('li');
  if (found === null) throw new Error(title);
  return found;
};

describe('TaskBoard', () => {
  const wipBoard = () => serve([
    task(101, 'Write the spec', 'In progress', 'V1'), task(102, 'Fix the parser', 'In progress', 'V2'), task(103, 'Ship the build', 'In progress', 'V3'),
    task(104, 'Plan the week', 'Todo', 'V1'), task(105, 'Subtask', 'Todo', 'V2', { parentId: uuid(104) }),
    task(106, 'Old done', 'Done', 'V1', { completedAt: '2026-01-01T00:00:00.000Z' }), task(107, 'Recent done', 'Done', 'V2', { completedAt: new Date().toISOString() }),
  ]);

  it('lays out the project status set with a WIP header that counts visible / full · limit and turns amber past the limit', async () => {
    wipBoard();
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    const progress = await screen.findByRole('region', { name: 'In progress' });
    expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual(['Backlog', 'Todo', 'In progress', 'Review']);
    expect(within(progress).getByTestId('wip-count')).toHaveTextContent('3 / 3 · 2');
    expect(within(progress).getByTestId('wip-count').parentElement).toHaveAttribute('data-over');
    expect(within(progress).getByText('Over the WIP limit by 1')).toBeInTheDocument();
    expect(within(column('Todo')).queryByText('Subtask')).not.toBeInTheDocument();
    expect(within(column('Todo')).getByRole('img', { name: 'Sub-tasks: 0 of 1 done' })).toBeInTheDocument();
    expect(screen.getByText('5 of 5 tasks')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Filter cards' }), { target: { value: 'parser' } });
    expect(within(progress).getByTestId('wip-count')).toHaveTextContent('1 / 3 · 2');
    expect(within(progress).getByTestId('wip-count').parentElement).toHaveAttribute('data-over');
    expect(screen.getByText('1 of 5 tasks')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Expand Done, 0 tasks' })).toBeInTheDocument();
  });

  it('counts WIP over every top-level task of the status on an epic-filtered board', async () => {
    const epicId = uuid(7001);
    serve([
      task(1401, 'Outside one', 'In progress', 'V1'), task(1402, 'Outside two', 'In progress', 'V2'),
      task(1403, 'In the epic', 'In progress', 'V3', { epicId }),
    ]);
    renderWithProviders(<TaskBoard projectId={projectId} epicId={encodePublicId('epc', epicId) ?? ''} renderEpic={defaultRenderEpic} />);

    const progress = await screen.findByRole('region', { name: 'In progress' });
    expect(within(progress).getByText('In the epic')).toBeInTheDocument();
    expect(within(progress).queryByText('Outside one')).not.toBeInTheDocument();
    expect(within(progress).getByTestId('wip-count')).toHaveTextContent('1 / 3 · 2');
    expect(within(progress).getByTestId('wip-count').parentElement).toHaveAttribute('data-over');
  });

  it('opens a card in the inspector on a click or Enter, publishes the card order and marks the open card, but not after a drag', async () => {
    wipBoard();
    const open = vi.fn();
    const lists: (readonly string[])[] = [];
    const inspector = { openRef: 'TSK-104', open, publishList: (refs: readonly string[]) => { lists.push(refs); return () => undefined; } };
    renderWithProviders(<TaskInspectorContext value={inspector}><TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} /></TaskInspectorContext>);
    await screen.findByText('Write the spec');
    expect(lists.at(-1)).toEqual(['TSK-104', 'TSK-101', 'TSK-102', 'TSK-103']);
    expect(card('Plan the week')).toHaveAttribute('data-selected');
    expect(card('Write the spec')).not.toHaveAttribute('data-selected');

    const spec = card('Write the spec');
    fireEvent.pointerDown(spec, { clientX: 10, clientY: 10 });
    fireEvent.click(spec, { clientX: 11, clientY: 10 });
    expect(open).toHaveBeenLastCalledWith('TSK-101', spec);

    const parser = card('Fix the parser');
    parser.focus();
    fireEvent.keyDown(parser, { key: 'Enter' });
    expect(open).toHaveBeenLastCalledWith('TSK-102', parser);

    fireEvent.pointerDown(spec, { clientX: 10, clientY: 10 });
    fireEvent.click(spec, { clientX: 40, clientY: 10 });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('publishes the cards of a terminal column to the keyboard only while the column is expanded', async () => {
    wipBoard();
    const published: (readonly string[])[] = [];
    const layer = {
      register: () => () => undefined,
      dispatch: () => false,
      publishRows: (_scope: string, rows: readonly { ref: string }[]) => {
        published.push(rows.map((row) => row.ref));
        return () => undefined;
      },
      rows: () => [],
      subscribeRows: () => () => undefined,
      rowMarks: () => '',
    };
    renderWithProviders(<ShortcutLayerContext value={layer}><TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} /></ShortcutLayerContext>);
    await screen.findByText('Write the spec');
    expect(published.at(-1)).toEqual(['TSK-104', 'TSK-101', 'TSK-102', 'TSK-103']);

    fireEvent.click(screen.getByRole('button', { name: 'Expand Done, 1 task' }));
    await waitFor(() => expect(published.at(-1)).toEqual(['TSK-104', 'TSK-101', 'TSK-102', 'TSK-103', 'TSK-107']));
  });

  it('collapses done to a rail of recent cards that expands and collapses again', async () => {
    wipBoard();
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Expand Done, 1 task' }));
    expect(within(column('Done')).getByText('Recent done')).toBeInTheDocument();
    expect(screen.queryByText('Old done')).not.toBeInTheDocument();
    fireEvent.click(within(column('Done')).getByRole('button', { name: 'Collapse column' }));
    expect(screen.queryByRole('region', { name: 'Done' })).not.toBeInTheDocument();
  });

  it('moves a card with the keyboard in one PATCH of status and position, announces it and undoes it', async () => {
    const patches = serve([task(201, 'Draft the notes', 'Todo', 'V1'), task(202, 'Review the copy', 'Review', 'V2'), task(203, 'Check links', 'Review', 'V3')]);
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    await screen.findByText('Draft the notes');
    const item = card('Draft the notes');
    expect(item).toHaveAttribute('aria-roledescription', 'draggable card');
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    expect(screen.getByRole('status', { hidden: true, name: '' })).toHaveTextContent('Picked up Draft the notes. Todo, position 1 of 1.');
    expect(card('Draft the notes')).toHaveAttribute('data-dragging');
    fireEvent.keyDown(card('Draft the notes'), { key: 'ArrowRight' });
    fireEvent.keyDown(card('Draft the notes'), { key: 'ArrowRight' });
    expect(within(column('Review')).getByText('Draft the notes')).toBeInTheDocument();
    fireEvent.keyDown(card('Draft the notes'), { key: 'ArrowDown' });
    expect(screen.getByText('Review, position 2 of 3.')).toBeInTheDocument();
    fireEvent.keyDown(card('Draft the notes'), { key: ' ' });

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ id: encodePublicId('tsk', uuid(201)), ifMatch: '"1"', body: { statusId: encodePublicId('sts', statusNamed('Review').id), position: { after: encodePublicId('tsk', uuid(202)), before: encodePublicId('tsk', uuid(203)) } } });
    expect(within(column('Review')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringContaining('Review the copy'), expect.stringContaining('Draft the notes'), expect.stringContaining('Check links'),
    ]);
    expect(await screen.findByText('Moved “Draft the notes” to Review — over the WIP limit')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({ id: encodePublicId('tsk', uuid(201)), ifMatch: '"2"', body: { statusId: encodePublicId('sts', statusNamed('Todo').id), position: { before: encodePublicId('tsk', uuid(202)) } } });
    await waitFor(() => expect(within(column('Todo')).getByText('Draft the notes')).toBeInTheDocument());
  });

  it('cancels a keyboard lift with Escape and dims the one illegal target of a done card', async () => {
    const patches = serve([task(301, 'Shipped it', 'Done', 'V1', { completedAt: new Date().toISOString() })]);
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Expand Done, 1 task' }));
    const item = card('Shipped it');
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    expect(screen.getByRole('button', { name: 'Expand Cancelled, 0 tasks' })).toHaveAttribute('data-dimmed');
    expect(column('Review')).not.toHaveAttribute('data-dimmed');
    fireEvent.keyDown(card('Shipped it'), { key: 'ArrowRight' });
    expect(within(column('Done')).getByText('Shipped it')).toBeInTheDocument();
    fireEvent.keyDown(card('Shipped it'), { key: 'ArrowLeft' });
    expect(within(column('Review')).getByText('Shipped it')).toBeInTheDocument();
    fireEvent.keyDown(card('Shipped it'), { key: 'Escape' });
    expect(within(column('Done')).getByText('Shipped it')).toBeInTheDocument();
    expect(screen.getByText('Move of Shipped it cancelled.')).toBeInTheDocument();
    expect(patches).toHaveLength(0);
  });

  it('rolls a refused move back, shows why and refetches so the retry carries the current version', async () => {
    const tasks = [task(401, 'Stale card', 'Todo', 'V1')];
    const patches = serve(tasks, (patch, index) => {
      if (index > 0) return HttpResponse.json({ ok: true, data: { task: { ...tasks[0], version: 6 }, auditEventId: 'aud_01kc000000e0080000000000a1' } });
      tasks[0] = task(401, 'Stale card', 'Todo', 'V1', { version: 5 });
      return HttpResponse.json(
        toProblem({ code: 'precondition_failed', message: 'Task version has changed' }, { instance: '/api/test', requestId: 'test-request' }),
        { status: 412, headers: { 'content-type': 'application/problem+json' } },
      );
    });
    let reads = 0;
    server.use(http.get('/api/v1/tasks', () => {
      reads += 1;
      return HttpResponse.json({ ok: true, data: { items: tasks, nextCursor: null } });
    }));
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    const item = card((await screen.findByText('Stale card')).textContent ?? '');
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    fireEvent.keyDown(card('Stale card'), { key: 'ArrowRight' });
    fireEvent.keyDown(card('Stale card'), { key: 'Enter' });
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(await screen.findByText('A conflicting change happened')).toBeInTheDocument();
    expect(within(column('Todo')).getByText('Stale card')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(reads).toBe(2));

    const retry = card('Stale card');
    act(() => retry.focus());
    fireEvent.keyDown(retry, { key: ' ' });
    fireEvent.keyDown(card('Stale card'), { key: 'ArrowRight' });
    fireEvent.keyDown(card('Stale card'), { key: 'Enter' });
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]?.ifMatch).toBe('"5"');
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  });

  it('cancels a keyboard lift when the pointer presses outside it, so the board takes a new lift', async () => {
    const patches = serve([task(601, 'First card', 'Todo', 'V1'), task(602, 'Second card', 'Todo', 'V2')]);
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    const first = card((await screen.findByText('First card')).textContent ?? '');
    act(() => first.focus());
    fireEvent.keyDown(first, { key: ' ' });
    expect(card('First card')).toHaveAttribute('data-dragging');
    fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Filter cards' }));
    expect(card('First card')).not.toHaveAttribute('data-dragging');
    expect(screen.getByText('Move of First card cancelled.')).toBeInTheDocument();

    const second = card('Second card');
    act(() => second.focus());
    fireEvent.keyDown(second, { key: ' ' });
    expect(screen.getByRole('status', { hidden: true, name: '' })).toHaveTextContent('Picked up Second card. Todo, position 2 of 2.');
    act(() => screen.getByRole('textbox', { name: 'Filter cards' }).focus());
    expect(card('Second card')).not.toHaveAttribute('data-dragging');
    expect(screen.getByRole('textbox', { name: 'Filter cards' })).toHaveFocus();
    expect(patches).toHaveLength(0);
  });

  it('keeps focus on a card dropped with the keyboard into the collapsed Done column', async () => {
    serve([task(701, 'Finish me', 'Todo', 'V1')]);
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    const item = card((await screen.findByText('Finish me')).textContent ?? '');
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    for (let step = 0; step < 3; step += 1) fireEvent.keyDown(card('Finish me'), { key: 'ArrowRight' });
    expect(within(column('Done')).getByText('Finish me')).toBeInTheDocument();
    fireEvent.keyDown(card('Finish me'), { key: ' ' });

    expect(within(column('Done')).getByText('Finish me')).toBeInTheDocument();
    expect(card('Finish me')).toHaveFocus();
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  });

  it('puts the card back between its old neighbours on Undo even while the filter hides them', async () => {
    const patches = serve([task(801, 'Alpha', 'Todo', 'V1'), task(802, 'Bravo', 'Todo', 'V2'), task(803, 'Charlie', 'Todo', 'V3')]);
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    await screen.findByText('Bravo');
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter cards' }), { target: { value: 'bravo' } });
    const item = card('Bravo');
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    fireEvent.keyDown(card('Bravo'), { key: 'ArrowRight' });
    fireEvent.keyDown(card('Bravo'), { key: ' ' });
    await waitFor(() => expect(patches).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]?.body).toEqual({ statusId: encodePublicId('sts', statusNamed('Todo').id), position: { after: encodePublicId('tsk', uuid(801)) } });

    fireEvent.change(screen.getByRole('textbox', { name: 'Filter cards' }), { target: { value: '' } });
    await waitFor(() => expect(within(column('Todo')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringContaining('Alpha'), expect.stringContaining('Bravo'), expect.stringContaining('Charlie'),
    ]));
  });

  const withLayout = (run: (at: (name: string) => number) => void, scroller = new DOMRect(0, 0, 3000, 900)) => {
    const columnBox = (element: Element) => {
      const host = element.closest('[data-board-column]');
      const index = host === null ? -1 : [...document.querySelectorAll('[data-board-column]')].indexOf(host);
      return { host, left: index * 300 };
    };
    const layout = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function box(this: Element) {
      const { host, left } = columnBox(this);
      if (host === this) return new DOMRect(left, 0, 280, 800);
      if (host !== null && this.hasAttribute('data-task-card')) return new DOMRect(left, 100 + [...host.querySelectorAll('[data-task-card]')].indexOf(this) * 80, 280, 72);
      if (this.hasAttribute('data-board-scroller')) return scroller;
      return new DOMRect(0, 0, 3000, 900);
    });
    const scrollport = (axis: 'width' | 'height') => function size(this: HTMLElement) {
      return this.hasAttribute('data-board-scroller') ? scroller[axis] - SCROLLBAR : 0;
    };
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(scrollport('width'));
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(scrollport('height'));
    try {
      const keys = [...document.querySelectorAll<HTMLElement>('[data-board-column]')].map((element) => element.dataset['boardColumn']);
      run((name) => keys.indexOf(encodePublicId('sts', statusNamed(name).id) ?? '') * 300 + 140);
    } finally {
      layout.mockRestore();
      width.mockRestore();
      height.mockRestore();
    }
  };

  it('cancels a pointer drop released over the native horizontal scrollbar strip under a legal column', async () => {
    const patches = serve([task(1601, 'Closed card', 'Done', 'V1', { completedAt: new Date().toISOString() }), task(1602, 'Under review', 'Review', 'V1')]);
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Expand Done, 1 task' }));
    withLayout((at) => {
      fireEvent.pointerDown(card('Closed card'), { button: 0, pointerType: 'mouse', clientX: at('Done'), clientY: 130 });
      fireEvent.pointerMove(window, { clientX: at('Done') - 20, clientY: 130 });
      fireEvent.pointerMove(window, { clientX: at('Review'), clientY: 300 });
      expect(column('Review')).toHaveAttribute('data-target');
      fireEvent.pointerUp(window, { clientX: at('Review'), clientY: 900 - SCROLLBAR / 2 });
    });
    expect(screen.getByText('Move of Closed card cancelled.')).toBeInTheDocument();
    await act(async () => { await Promise.resolve(); });
    expect(patches).toHaveLength(0);
  });

  it('cancels a pointer drag released over a dimmed column after passing a legal one', async () => {
    const patches = serve([task(901, 'Closed card', 'Done', 'V1', { completedAt: new Date().toISOString() }), task(902, 'Under review', 'Review', 'V1')]);
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Expand Done, 1 task' }));
    withLayout((at) => {
      const doneCard = card('Closed card');
      const start = at('Done');
      fireEvent.pointerDown(doneCard, { button: 0, pointerType: 'mouse', clientX: start, clientY: 130 });
      fireEvent.pointerMove(window, { clientX: start - 20, clientY: 130 });
      fireEvent.pointerMove(window, { clientX: at('Review'), clientY: 300 });
      expect(column('Review')).toHaveAttribute('data-target');
      fireEvent.pointerMove(window, { clientX: at('Cancelled'), clientY: 300 });
      expect(column('Review')).not.toHaveAttribute('data-target');
      fireEvent.pointerUp(window, { clientX: at('Cancelled'), clientY: 300 });
    });
    expect(within(column('Done')).getByText('Closed card')).toBeInTheDocument();
    expect(screen.getByText('Move of Closed card cancelled.')).toBeInTheDocument();
    expect(patches).toHaveLength(0);
  });

  it('commits a pointer drop only where the pointer is released, inside the board and over a legal column', async () => {
    const patches = serve([task(1001, 'Closed card', 'Done', 'V1', { completedAt: new Date().toISOString() }), task(1002, 'Under review', 'Review', 'V1')]);
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Expand Done, 1 task' }));
    withLayout((at) => {
      const drag = (release: { clientX: number; clientY: number }) => {
        fireEvent.pointerDown(card('Closed card'), { button: 0, pointerType: 'mouse', clientX: at('Done'), clientY: 130 });
        fireEvent.pointerMove(window, { clientX: at('Done') - 20, clientY: 130 });
        fireEvent.pointerMove(window, { clientX: at('Review'), clientY: 300 });
        expect(column('Review')).toHaveAttribute('data-target');
        fireEvent.pointerUp(window, release);
      };
      drag({ clientX: at('Review'), clientY: 1200 });
      expect(screen.getByText('Move of Closed card cancelled.')).toBeInTheDocument();
      drag({ clientX: at('Cancelled'), clientY: 300 });
      expect(patches).toHaveLength(0);
      drag({ clientX: at('Review'), clientY: 300 });
    });
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.body).toMatchObject({ statusId: encodePublicId('sts', statusNamed('Review').id) });
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  });

  it('cancels a pointer drop released beside the board over the part of a column scrolled out of view', async () => {
    const patches = serve([task(1401, 'Closed card', 'Done', 'V1', { completedAt: new Date().toISOString() }), task(1402, 'Under review', 'Review', 'V1')]);
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Expand Done, 1 task' }));
    const keys = [...document.querySelectorAll<HTMLElement>('[data-board-column]')].map((element) => element.dataset['boardColumn']);
    const reviewLeft = keys.indexOf(encodePublicId('sts', statusNamed('Review').id) ?? '') * 300;
    withLayout((at) => {
      const drag = (release: { clientX: number; clientY: number }) => {
        fireEvent.pointerDown(card('Closed card'), { button: 0, pointerType: 'mouse', clientX: at('Done'), clientY: 130 });
        fireEvent.pointerMove(window, { clientX: at('Done') - 20, clientY: 130 });
        fireEvent.pointerMove(window, { clientX: at('Review'), clientY: 300 });
        expect(column('Review')).toHaveAttribute('data-target');
        fireEvent.pointerUp(window, release);
      };
      drag({ clientX: reviewLeft + 20, clientY: 300 });
      expect(screen.getByText('Move of Closed card cancelled.')).toBeInTheDocument();
      expect(patches).toHaveLength(0);
      drag({ clientX: at('Review'), clientY: 300 });
    }, new DOMRect(reviewLeft + 60, 0, 3000, 900));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.body).toMatchObject({ statusId: encodePublicId('sts', statusNamed('Review').id) });
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  });

  it('closes the Undo of a move whose undo was refused, so dismissing the error never offers the stale undo again', async () => {
    const tasks = [task(1501, 'Edited elsewhere', 'Todo', 'V1')];
    const patches = serve(tasks, (patch, index) => index === 0
      ? HttpResponse.json({ ok: true, data: { task: { ...tasks[0], version: 2 }, auditEventId: 'aud_01kc000000e0080000000000a1' } })
      : HttpResponse.json(
        toProblem({ code: 'precondition_failed', message: 'Task version has changed' }, { instance: '/api/test', requestId: 'test-request' }),
        { status: 412, headers: { 'content-type': 'application/problem+json' } },
      ));
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    const item = card((await screen.findByText('Edited elsewhere')).textContent ?? '');
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    fireEvent.keyDown(card('Edited elsewhere'), { key: 'ArrowRight' });
    fireEvent.keyDown(card('Edited elsewhere'), { key: ' ' });
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('A conflicting change happened')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText('A conflicting change happened')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.queryByText('Moved “Edited elsewhere” to In progress')).not.toBeInTheDocument();
    expect(patches).toHaveLength(2);
  });

  it('keeps the Undo of a move whose undo failed in transport, so dismissing the error offers the retry', async () => {
    const tasks = [task(1701, 'Flaky network', 'Todo', 'V1')];
    const patches = serve(tasks, (_patch, index) => index === 0
      ? HttpResponse.json({ ok: true, data: { task: { ...tasks[0], version: 2 }, auditEventId: 'aud_01kc000000e0080000000000a2' } })
      : HttpResponse.error());
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    const item = card((await screen.findByText('Flaky network')).textContent ?? '');
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    fireEvent.keyDown(card('Flaky network'), { key: 'ArrowRight' });
    fireEvent.keyDown(card('Flaky network'), { key: ' ' });
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(patches).toHaveLength(3));
    expect(patches[2]).toEqual(patches[1]);
  });

  it('brings back the Undo of a newer move once a refused older undo is dismissed, however long the error stayed up', async () => {
    const tasks = [task(1301, 'Card A', 'Todo', 'V1'), task(1302, 'Card B', 'Todo', 'V2')];
    let refuseUndo: (response: Response) => void = () => undefined;
    const patches = serve(tasks, (patch, index) => {
      if (index === 1) return new Promise<Response>((resolve) => { refuseUndo = resolve; });
      const current = tasks.find((candidate) => candidate.id === patch.id);
      return HttpResponse.json({ ok: true, data: { task: { ...current, version: 2 }, auditEventId: 'aud_01kc000000e0080000000000a1' } });
    });
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    const moveRight = (title: string) => {
      const item = card(title);
      act(() => item.focus());
      fireEvent.keyDown(item, { key: ' ' });
      fireEvent.keyDown(card(title), { key: 'ArrowRight' });
      fireEvent.keyDown(card(title), { key: ' ' });
    };
    await screen.findByText('Card A');
    moveRight('Card A');
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    moveRight('Card B');
    expect(await screen.findByText('Moved “Card B” to In progress')).toBeInTheDocument();
    refuseUndo(HttpResponse.json(
      toProblem({ code: 'conflict', message: 'Conflict' }, { instance: '/api/test', requestId: 'test-request' }),
      { status: 409, headers: { 'content-type': 'application/problem+json' } },
    ));
    await waitFor(() => expect(screen.queryByText('Moved “Card B” to In progress')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    const later = Date.now() + UNDO_WINDOW_MS + 1_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(await screen.findByText('Moved “Card B” to In progress')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(patches).toHaveLength(4));
    } finally {
      clock.mockRestore();
    }
    expect(patches[3]).toMatchObject({ id: encodePublicId('tsk', uuid(1302)), body: { statusId: encodePublicId('sts', statusNamed('Todo').id) } });
  });

  it('moves a card out of an archived status without offering an Undo back into it', async () => {
    const parked: Status = { ...statusNamed('In progress'), id: uuid(9100), name: 'Parked', rank: `${statusNamed('In progress').rank}V`, archivedAt: '2026-11-01T00:00:00.000Z' };
    const tasks = [taskToWire(taskFixture({ id: uuid(1101), title: 'Parked card', ref: 'TSK-1101', projectId: PROJECT, statusId: parked.id, statusCategory: 'started', rank: 'V1' }))];
    const patches = serve(tasks);
    server.use(http.get('/api/v1/statuses', () => HttpResponse.json({ ok: true, data: { items: [...statuses, parked].map(statusToWire), nextCursor: null } })));
    renderWithProviders(<TaskBoard projectId={projectId} renderEpic={defaultRenderEpic} />);

    const item = card((await screen.findByText('Parked card')).textContent ?? '');
    expect(column('Parked')).toBeInTheDocument();
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    fireEvent.keyDown(card('Parked card'), { key: 'ArrowRight' });
    expect(within(column('Review')).getByText('Parked card')).toBeInTheDocument();
    fireEvent.keyDown(card('Parked card'), { key: ' ' });
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.body).toMatchObject({ statusId: encodePublicId('sts', statusNamed('Review').id) });
    expect(await screen.findByText('Moved “Parked card” to Review — over the WIP limit')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  });

  it('holds a cross-project card in place while its project statuses are unknown', async () => {
    const patches = serve([task(1201, 'First started', 'In progress', 'V1'), task(1202, 'Second started', 'In progress', 'V2')]);
    server.use(http.get('/api/v1/statuses', () => HttpResponse.json(
      toProblem({ code: 'internal', message: 'Statuses unavailable' }, { instance: '/api/test', requestId: 'test-request' }),
      { status: 500, headers: { 'content-type': 'application/problem+json' } },
    )));
    renderWithProviders(<TaskBoard renderEpic={defaultRenderEpic} />);

    const item = card((await screen.findByText('First started')).textContent ?? '');
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    expect(column('In progress')).toHaveAttribute('data-dimmed');
    fireEvent.keyDown(card('First started'), { key: 'ArrowDown' });
    fireEvent.keyDown(card('First started'), { key: 'ArrowRight' });
    fireEvent.keyDown(card('First started'), { key: ' ' });
    expect(screen.getByText('Move of First started cancelled.')).toBeInTheDocument();
    expect(within(column('In progress')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringContaining('First started'), expect.stringContaining('Second started'),
    ]);
    expect(patches).toHaveLength(0);
  });

  it('groups a cross-project board by status category and picks the task project status of the target category', async () => {
    const patches = serve([task(501, 'Cross card', 'Todo', 'V1')]);
    renderWithProviders(<TaskBoard renderEpic={defaultRenderEpic} />);

    await screen.findByText('Cross card');
    expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual(['Backlog', 'To do', 'In progress']);
    const item = card('Cross card');
    act(() => item.focus());
    fireEvent.keyDown(item, { key: ' ' });
    fireEvent.keyDown(card('Cross card'), { key: 'ArrowRight' });
    fireEvent.keyDown(card('Cross card'), { key: ' ' });
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.body).toEqual({ statusId: encodePublicId('sts', statusNamed('In progress').id), position: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  });
});
