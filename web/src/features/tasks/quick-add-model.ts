import { z } from 'zod';

import type { QuickAddOutput, QuickAddPreview } from '@taskoid/contract';
import { parseQuickAdd, quickAddBlockerCodeSchema, type QuickAddParse, type QuickAddToken } from '@taskoid/domain';

type TokenTone = 'time' | 'name' | 'priority' | 'warn';

interface Segment {
  start: number;
  text: string;
  tone: TokenTone | null;
  priority: number;
}

type Resolution = QuickAddPreview['resolutions'][number];
type NameStatus = Resolution['status'] | 'checking';
type DateValue = Extract<QuickAddToken, { kind: 'date' }>['value'];

interface Span {
  start: number;
  end: number;
  text: string;
}

export type Chip = Span & (
  | { kind: 'date'; field: 'due' | 'deadline' | 'start'; value: DateValue }
  | { kind: 'priority'; priority: number }
  | { kind: 'duration'; minutes: number }
  | { kind: 'recurrence'; recognized: boolean }
  | { kind: 'name'; name: 'project' | 'section' | 'label' | 'assignee'; label: string; status: NameStatus; candidates: number }
  | { kind: 'warning'; code: 'duplicate' | 'date_not_recognized' | 'assignee_not_recognized' }
);

export interface QuickAddView {
  segments: Segment[];
  chips: Chip[];
  problems: ('empty_title' | 'title_too_long' | 'project_required')[];
  confirmed: boolean;
}

export interface ParseContext {
  now: Date;
  timezone: string;
  locale: 'en' | 'pl';
  weekStart: number;
}

export interface QuickAddDefaults {
  projectId?: string | undefined;
  sectionId?: string | undefined;
  epicId?: string | undefined;
}

export const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const previewOf = (output: QuickAddOutput | undefined): QuickAddPreview | null =>
  output !== undefined && 'mode' in output && output.mode === 'preview' ? output.preview : null;

interface RequestParts {
  text: string;
  now: Date;
  timezone: string;
  locale: 'en' | 'pl';
  projectId: string | undefined;
  sectionId: string | undefined;
}

export const quickAddRequest = ({ text, now, timezone, locale, projectId, sectionId }: RequestParts) => ({
  text, referenceInstant: now.toISOString(), timezone, locale,
  ...(projectId === undefined ? {} : { projectId }),
  ...(sectionId === undefined ? {} : { sectionId }),
});

export const parseLocally = (text: string, context: ParseContext): QuickAddParse | null =>
  text.trim() === '' ? null : parseQuickAdd(text, {
    referenceInstant: context.now.toISOString(), timezone: context.timezone, locale: context.locale, weekStart: context.weekStart,
  });

const sameSpec = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const onlyAddsDue = (typed: QuickAddParse, dated: QuickAddParse) =>
  dated.due !== null && dated.title === typed.title && sameSpec(dated.start, typed.start) && sameSpec(dated.deadline, typed.deadline)
  && dated.recurrence?.text === typed.recurrence?.text && dated.recurrence?.recognized === typed.recurrence?.recognized;

interface Dated {
  sent: string;
  parse: QuickAddParse | null;
}

/** A trailing word such as `start:` or `on` can capture the bare token, so the explicit `due:` form is the fallback. */
export const withDefaultDue = (text: string, local: QuickAddParse | null, defaultDue: string | undefined, context: ParseContext): Dated => {
  if (defaultDue === undefined || local === null || local.due !== null) return { sent: text, parse: local };
  const trimmed = text.replace(/\s+$/u, '');
  for (const token of [defaultDue, `due:${defaultDue}`]) {
    const sent = `${trimmed} ${token}`;
    const parse = parseLocally(sent, context);
    if (parse !== null && onlyAddsDue(local, parse)) return { sent, parse };
  }
  return { sent: text, parse: local };
};

export const isAddedChip = (typed: string, chip: { start: number }) => chip.start >= typed.trimEnd().length;

const isWarnToken = (token: QuickAddToken, statusAt: (token: QuickAddToken) => NameStatus) => {
  if (token.kind === 'recurrence') return !token.recognized;
  if (token.kind === 'project' || token.kind === 'section' || token.kind === 'label' || token.kind === 'assignee') {
    const status = statusAt(token);
    return status === 'unknown' || status === 'ambiguous';
  }
  return false;
};

const toneOf = (token: QuickAddToken, warn: boolean): TokenTone => {
  if (warn) return 'warn';
  switch (token.kind) {
    case 'priority': return 'priority';
    case 'project': case 'section': case 'label': case 'assignee': return 'name';
    case 'date': case 'duration': case 'recurrence': return 'time';
  }
};

const segmentsOf = (text: string, tokens: readonly QuickAddToken[], statusAt: (token: QuickAddToken) => NameStatus): Segment[] => {
  const segments: Segment[] = [];
  let cursor = 0;
  for (const token of [...tokens].sort((a, b) => a.start - b.start)) {
    if (token.start < cursor || token.end > text.length) continue;
    if (token.start > cursor) segments.push({ start: cursor, text: text.slice(cursor, token.start), tone: null, priority: 4 });
    segments.push({ start: token.start, text: text.slice(token.start, token.end), tone: toneOf(token, isWarnToken(token, statusAt)), priority: token.kind === 'priority' ? token.priority : 4 });
    cursor = token.end;
  }
  if (cursor < text.length) segments.push({ start: cursor, text: text.slice(cursor), tone: null, priority: 4 });
  return segments;
};

const nameLabel = (token: Extract<QuickAddToken, { kind: 'project' | 'section' | 'label' | 'assignee' }>, resolution: Resolution | undefined) => {
  if (resolution?.status === 'resolved' && resolution.name !== null) return resolution.name;
  if (token.kind === 'assignee') return token.text;
  return token.name;
};

/**
 * The browser parse is instant and drives highlighting; the server preview, once it answers for the same text,
 * is the truth for values, name resolution and blockers.
 */
export const quickAddView = (text: string, local: QuickAddParse | null, preview: QuickAddPreview | null, typed = text): QuickAddView => {
  const confirmed = preview !== null && preview.metadata.originalText === text;
  const source = confirmed ? preview : null;
  const tokens = source?.tokens ?? local?.tokens ?? [];
  const warnings = source?.warnings ?? local?.warnings ?? [];
  const resolutionAt = (token: QuickAddToken) => source?.resolutions.find((entry) => entry.start === token.start && entry.end === token.end);
  const statusAt = (token: QuickAddToken): NameStatus => resolutionAt(token)?.status ?? 'checking';
  const chips: Chip[] = [];
  for (const token of tokens) {
    const span = { start: token.start, end: token.end, text: token.text };
    switch (token.kind) {
      case 'date': chips.push({ ...span, kind: 'date', field: token.field, value: token.value }); break;
      case 'priority': chips.push({ ...span, kind: 'priority', priority: token.priority }); break;
      case 'duration': chips.push({ ...span, kind: 'duration', minutes: token.minutes }); break;
      case 'recurrence': chips.push({ ...span, kind: 'recurrence', recognized: token.recognized }); break;
      case 'project': case 'section': case 'label': case 'assignee': {
        const resolution = resolutionAt(token);
        chips.push({ ...span, kind: 'name', name: token.kind, label: nameLabel(token, resolution), status: statusAt(token), candidates: resolution?.candidates.length ?? 0 });
        break;
      }
    }
  }
  for (const warning of warnings) {
    if (warning.code !== 'empty_title') chips.push({ start: warning.start, end: warning.end, text: warning.text, kind: 'warning', code: warning.code });
  }
  const problems = (source?.blockers ?? []).flatMap((blocker) =>
    blocker.code === 'empty_title' || blocker.code === 'title_too_long' || blocker.code === 'project_required' ? [blocker.code] : []);
  return { segments: segmentsOf(typed, tokens, statusAt), chips, problems, confirmed };
};

export interface Destination {
  projectId: string;
  sectionId: string | undefined;
}

type NameChip = Extract<Chip, { kind: 'name' }>;

const typedName = (view: QuickAddView, name: NameChip['name']) =>
  view.chips.find((chip): chip is NameChip => chip.kind === 'name' && chip.name === name);

interface TypedDestination {
  destination: Destination | null;
  section: NameChip | undefined;
}

export const typedDestination = (
  view: QuickAddView, preview: QuickAddPreview | null, base: Destination | null, projectIdOf: (name: string) => string | undefined,
): TypedDestination => {
  const project = typedName(view, 'project');
  const section = typedName(view, 'section');
  const task = view.confirmed ? preview?.task ?? null : null;
  const typedSectionId = section === undefined ? undefined : task?.sectionId ?? undefined;
  const typedProjectId = project === undefined ? undefined : task?.projectId ?? (project.status === 'resolved' ? projectIdOf(project.label) : undefined);
  if (typedProjectId !== undefined) return { destination: { projectId: typedProjectId, sectionId: typedSectionId }, section };
  if (base === null) return { destination: null, section };
  const sectionId = project === undefined && section === undefined ? base.sectionId : typedSectionId;
  return { destination: { projectId: base.projectId, sectionId }, section };
};

export const removeSpan = (text: string, start: number, end: number): string => {
  const before = text.slice(0, start).replace(/\s+$/u, '');
  const after = text.slice(end).replace(/^\s+/u, '');
  return before === '' || after === '' ? `${before}${after}` : `${before} ${after}`;
};

export const appendToken = (text: string, token: string): string => {
  const trimmed = text.replace(/\s+$/u, '');
  return trimmed === '' ? token : `${trimmed} ${token}`;
};

const unresolvedSchema = z.object({
  reason: z.literal('quick_add_unresolved'),
  blockers: z.array(z.object({ code: quickAddBlockerCodeSchema })).min(1),
});

export type CreateRefusal = 'one_off' | 'unresolved' | null;

/** Only a refusal whose every blocker is a recurrence can be confirmed as a one-off; any other blocker needs an edit. */
export const createRefusal = (details: unknown): CreateRefusal => {
  const parsed = unresolvedSchema.safeParse(details);
  if (!parsed.success) return null;
  return parsed.data.blockers.every((blocker) => blocker.code === 'recurrence_recognized' || blocker.code === 'recurrence_not_recognized') ? 'one_off' : 'unresolved';
};
