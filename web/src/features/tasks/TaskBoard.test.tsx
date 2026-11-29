import { statusToWire, taskToWire, toProblem } from '@taskoid/contract';
import { defaultStatuses, encodePublicId, type Status } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { TaskBoard } from './TaskBoard.js';
import { defaultRenderEpic } from './task-rows.js';

const PROJECT = '018f1234-5678-7000-8000-000000000003';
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
  return HttpResponse.json({ ok: true, data: { task: { ...current, version: index + 2 }, ...(index === 0 ? { warnings: [{ code: 'wip_exceeded', statusId: encodePublicId('sts', statusNamed('Review').id), count: 1, limit: 1 }] } : {}) } });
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
    const patches = serve([task(201, 'Draft the notes', 'Todo', 'V1'), task(202, 'Review the copy', 'Review', 'V1'), task(203, 'Check links', 'Review', 'V2')]);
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
    expect(patches[1]).toEqual({ id: encodePublicId('tsk', uuid(201)), ifMatch: '"2"', body: { statusId: encodePublicId('sts', statusNamed('Todo').id), position: {} } });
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

  it('rolls a refused move back and shows why', async () => {
    const patches = serve([task(401, 'Stale card', 'Todo', 'V1')], () => HttpResponse.json(
      toProblem({ code: 'precondition_failed', message: 'Task version has changed' }, { instance: '/api/test', requestId: 'test-request' }),
      { status: 412, headers: { 'content-type': 'application/problem+json' } },
    ));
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
