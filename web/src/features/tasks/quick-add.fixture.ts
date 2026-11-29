import { quickAddPreviewToWire, toProblem, type QuickAddPreview } from '@taskoid/contract';
import { parseQuickAdd, resolveQuickAdd, validation, type QuickAddDirectory } from '@taskoid/domain';
import { HttpResponse } from 'msw';

const FIXTURE_ACTOR = '018f1234-5678-7000-8000-000000000005';
export const FIXTURE_REFERENCE = '2026-11-29T18:30:00+01:00';

const emptyDirectory: QuickAddDirectory = { projects: [], sections: [], labels: [], actors: [] };

export const previewFor = (text: string, directory: QuickAddDirectory = emptyDirectory, referenceInstant = FIXTURE_REFERENCE): QuickAddPreview => {
  const parse = parseQuickAdd(text, { referenceInstant, timezone: 'Europe/Warsaw', locale: 'pl' });
  return quickAddPreviewToWire(parse, resolveQuickAdd(parse, directory, FIXTURE_ACTOR));
};

export const refuseQuickAdd = (blockers: { code: string; start: number; end: number; text: string }[]) => HttpResponse.json(
  toProblem(validation('Quick add has unresolved tokens', { reason: 'quick_add_unresolved', blockers }), { instance: '/api/v1/tasks/quick', requestId: 'test' }),
  { status: 400, headers: { 'content-type': 'application/problem+json' } },
);
