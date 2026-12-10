import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { type ApiClient } from '@taskoid/client';
import { quickAddInputSchema, type QuickAddPreview } from '@taskoid/contract';
import { isOneOffBlocker } from '@taskoid/domain';
import { requireValue } from './client.js';
import { taskLink } from './links.js';

const PREVIEW_DELAY_MS = 300;

const blockerLabels = {
  unknown_name: 'Unknown name',
  ambiguous_name: 'Ambiguous name',
  recurrence_recognized: 'Recurrence requires one-off confirmation',
  recurrence_not_recognized: 'Unrecognized recurrence requires one-off confirmation',
  empty_title: 'Add a task title',
  title_too_long: 'Task title is too long',
  project_required: 'Choose a project',
} satisfies Record<QuickAddPreview['blockers'][number]['code'], string>;

const describeToken = (preview: QuickAddPreview, token: QuickAddPreview['tokens'][number]) => {
  const resolved = preview.resolutions.find((item) => item.start === token.start && item.end === token.end && item.kind === token.kind);
  return resolved?.name ? `${token.text} → ${resolved.name}` : token.text;
};

const showPreview = (preview: QuickAddPreview) => ({
  title: preview.task.title,
  chips: preview.tokens.map((token) => describeToken(preview, token)),
  warnings: preview.warnings.map((warning) => `${warning.code.replaceAll('_', ' ')}: ${warning.text}`),
  blockers: preview.blockers.map((blocker) => `${blockerLabels[blocker.code]}${blocker.text ? `: ${blocker.text}` : ''}`),
  needsOneOff: preview.blockers.some(({ code }) => isOneOffBlocker(code)),
  canCreate: preview.blockers.every(({ code }) => isOneOffBlocker(code)),
});

export const createQuickAddActions = (
  client: (idempotencyKey?: string) => Pick<ApiClient, 'quickAddTask'>,
  newKey: () => string = randomUUID,
  now = () => new Date(),
) => {
  const preview = async (text: string, signal: AbortSignal) => {
    if (!text.trim()) return null;
    await delay(PREVIEW_DELAY_MS, undefined, { signal });
    const request = quickAddInputSchema.parse({ text: text.trim(), mode: 'preview', referenceInstant: now().toISOString() });
    const output = requireValue(await client().quickAddTask(request, false, signal));
    signal.throwIfAborted();
    if (!('mode' in output) || output.mode !== 'preview') throw new Error('Expected a Quick Add preview.');
    return { request, ...showPreview(output.preview) };
  };
  type Draft = NonNullable<Awaited<ReturnType<typeof preview>>>;
  let attempt: { draft: Draft; acceptOneOff: boolean; key: string } | undefined;
  let pending = false;

  const create = async (draft: Draft, acceptOneOff: boolean) => {
    if (pending) throw new Error('A task is already being created.');
    if (!draft.canCreate || (draft.needsOneOff && !acceptOneOff)) throw new Error('Resolve the Quick Add blockers first.');
    if (attempt?.draft !== draft || attempt.acceptOneOff !== acceptOneOff) {
      attempt = { draft, acceptOneOff, key: newKey() };
    }
    pending = true;
    try {
      const output = requireValue(await client(attempt.key).quickAddTask({ ...draft.request, mode: 'create', acceptOneOff }));
      if (!('mode' in output) || output.mode !== 'create') throw new Error('Expected a created task.');
      const created = { ref: output.task.ref, title: output.task.title, url: taskLink(output.task.id) };
      attempt = undefined;
      return created;
    } finally {
      pending = false;
    }
  };

  return { preview, create };
};
