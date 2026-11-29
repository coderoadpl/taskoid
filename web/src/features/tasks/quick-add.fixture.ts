import { quickAddPreviewToWire, type QuickAddPreview } from '@taskoid/contract';
import { parseQuickAdd, resolveQuickAdd, type QuickAddDirectory } from '@taskoid/domain';

export const FIXTURE_ACTOR = '018f1234-5678-7000-8000-000000000005';
export const FIXTURE_REFERENCE = '2026-11-29T18:30:00+01:00';

const emptyDirectory: QuickAddDirectory = { projects: [], sections: [], labels: [], actors: [] };

export const previewFor = (text: string, directory: QuickAddDirectory = emptyDirectory, referenceInstant = FIXTURE_REFERENCE): QuickAddPreview => {
  const parse = parseQuickAdd(text, { referenceInstant, timezone: 'Europe/Warsaw', locale: 'pl' });
  return quickAddPreviewToWire(parse, resolveQuickAdd(parse, directory, FIXTURE_ACTOR));
};
