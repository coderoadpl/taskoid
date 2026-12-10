import { type ApiClient } from '@taskoid/client';
import { quickAddPreviewSchema, type QuickAddPreview } from '@taskoid/contract';
import { ok } from '@taskoid/domain';
import { expect, it, vi } from 'vitest';
import { PROJECT_ID, STAMP, TASK_ID, wireTask, clientFailure } from './fixtures.js';
import { createQuickAddActions } from './quick-add.js';

const TEXT = 'Kupić uszczelkę jutro #Kamper p2';
const previewWire = (blockers: QuickAddPreview['blockers'] = []) => quickAddPreviewSchema.parse({
  task: {
    title: 'Kupić uszczelkę', projectId: PROJECT_ID, sectionId: null, labelIds: [], priority: 2,
    due: { kind: 'date', date: '2026-12-11' }, deadline: null, start: null, durationMinutes: null, assigneeActorId: null,
  },
  tokens: [
    { kind: 'date', start: 17, end: 22, text: 'jutro', field: 'due', value: { kind: 'date', date: '2026-12-11' } },
    { kind: 'project', start: 23, end: 30, text: '#Kamper', name: 'Kamper' },
    { kind: 'priority', start: 31, end: 33, text: 'p2', priority: 2 },
  ],
  resolutions: [{ kind: 'project', start: 23, end: 30, text: '#Kamper', status: 'resolved', id: PROJECT_ID, name: 'Kamper 2026', candidates: [] }],
  warnings: [{ code: 'duplicate', start: 31, end: 33, text: 'p2' }],
  blockers,
  metadata: { originalText: TEXT, tokens: [], parserVersion: '1', locale: 'pl', timezone: 'Europe/Warsaw', referenceInstant: STAMP },
});

const setup = (blockers: QuickAddPreview['blockers'] = []) => {
  const preview = previewWire(blockers);
  const quickAddTask = vi.fn<ApiClient['quickAddTask']>(async (input) => input.mode === 'create'
    ? ok({ mode: 'create', preview, task: wireTask() })
    : ok({ mode: 'preview', preview }));
  const client = vi.fn<(key?: string) => Pick<ApiClient, 'quickAddTask'>>(() => ({ quickAddTask }));
  const newKey = vi.fn<() => string>().mockReturnValueOnce('key-1').mockReturnValue('key-2');
  const actions = createQuickAddActions(client, newKey, () => new Date(STAMP));
  async function draft() {
    const result = await actions.preview(TEXT, new AbortController().signal);
    if (!result) throw new Error('Expected a draft');
    return result;
  }
  return { actions, client, quickAddTask, newKey, draft, preview };
};

it('debounces preview, cancels changed input, and skips blank input', async () => {
  const { actions, quickAddTask } = setup();
  const previous = new AbortController();
  const cancelled = actions.preview('Earlier text', previous.signal);
  const newSignal = new AbortController();
  const latest = actions.preview(` ${TEXT} `, newSignal.signal);
  expect(quickAddTask).not.toHaveBeenCalled();
  previous.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  await expect(actions.preview('   ', newSignal.signal)).resolves.toBeNull();
  await expect(latest).resolves.toMatchObject({
    title: 'Kupić uszczelkę', chips: ['jutro', '#Kamper → Kamper 2026', 'p2'], warnings: ['duplicate: p2'],
    canCreate: true, needsOneOff: false,
  });
  expect(quickAddTask).toHaveBeenCalledExactlyOnceWith({ text: TEXT, mode: 'preview', referenceInstant: STAMP, acceptOneOff: false }, false, newSignal.signal);
});

it('does not deliver an in-flight preview after its input was cancelled', async () => {
  const { actions, quickAddTask, preview } = setup();
  const controller = new AbortController();
  quickAddTask.mockImplementationOnce(async () => {
    controller.abort();
    return ok({ mode: 'preview', preview });
  });
  await expect(actions.preview(TEXT, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
});

it('retries with the same key and parsing reference, then reserves a fresh key for a new task', async () => {
  const { actions, draft, client, quickAddTask, newKey } = setup();
  const result = await draft();
  quickAddTask.mockResolvedValueOnce(clientFailure('Response was lost'));
  await expect(actions.create(result, false)).rejects.toThrow('Response was lost');
  await expect(actions.create(result, false)).resolves.toEqual({ ref: 'INB-1', title: 'Replace gasket', url: `taskoid://task/${TASK_ID}` });
  expect(quickAddTask.mock.calls[1]).toEqual(quickAddTask.mock.calls[2]);
  expect(quickAddTask.mock.calls[2]?.[0]).toEqual({ text: TEXT, mode: 'create', referenceInstant: STAMP, acceptOneOff: false });
  expect(client.mock.calls).toEqual([[], ['key-1'], ['key-1']]);
  expect(newKey).toHaveBeenCalledTimes(1);
  await actions.create(result, false);
  expect(client).toHaveBeenLastCalledWith('key-2');
});

it('sends only one create request while a submission is pending', async () => {
  const { actions, draft, quickAddTask } = setup();
  const result = await draft();
  const first = actions.create(result, false);
  await expect(actions.create(result, false)).rejects.toThrow('already being created');
  await first;
  expect(quickAddTask).toHaveBeenCalledTimes(2);
});

it('requires explicit one-off confirmation for recurrence', async () => {
  const { actions, draft, quickAddTask } = setup([{ code: 'recurrence_not_recognized', text: 'co okres', start: 0, end: 8 }]);
  const result = await draft();
  expect(result).toMatchObject({ blockers: ['Unrecognized recurrence requires one-off confirmation: co okres'], canCreate: true, needsOneOff: true });
  await expect(actions.create(result, false)).rejects.toThrow('blockers');
  await actions.create(result, true);
  expect(quickAddTask.mock.calls[1]?.[0]).toMatchObject({ mode: 'create', acceptOneOff: true });
});

it('does not waive unresolved names even when a one-off is confirmed', async () => {
  const { actions, draft, quickAddTask, newKey } = setup([{ code: 'unknown_name', text: '#Kamper', start: 23, end: 30 }]);
  const result = await draft();
  expect(result).toMatchObject({ blockers: ['Unknown name: #Kamper'], canCreate: false });
  await expect(actions.create(result, true)).rejects.toThrow('blockers');
  expect(quickAddTask).toHaveBeenCalledTimes(1);
  expect(newKey).not.toHaveBeenCalled();
});

it('rejects mismatched response modes rather than treating a preview as a write', async () => {
  const { actions, draft, quickAddTask, preview } = setup();
  quickAddTask.mockResolvedValueOnce(ok({ mode: 'create', task: wireTask(), preview }));
  await expect(draft()).rejects.toThrow('Expected a Quick Add preview');
  const result = await draft();
  quickAddTask.mockResolvedValueOnce(ok({ mode: 'preview', preview }));
  await expect(actions.create(result, false)).rejects.toThrow('Expected a created task');
});
