import { z } from 'zod';
import { foldText } from './quick-add-dates.js';
import type { QuickAddParse, QuickAddToken } from './quick-add.js';
import { TASK_TITLE_MAX } from './task.js';

export const quickAddDirectorySchema = z.object({
  projects: z.array(z.object({ id: z.uuid(), name: z.string(), key: z.string(), isInbox: z.boolean() })),
  sections: z.array(z.object({ id: z.uuid(), projectId: z.uuid(), name: z.string() })),
  labels: z.array(z.object({ id: z.uuid(), name: z.string() })),
  actors: z.array(z.object({ id: z.uuid(), kind: z.enum(['human', 'agent']), displayName: z.string(), agentKind: z.string().nullable(), hostLabel: z.string().nullable() })),
});
export type QuickAddDirectory = z.infer<typeof quickAddDirectorySchema>;

export const quickAddBlockerCodeSchema = z.enum(['unknown_name', 'ambiguous_name', 'recurrence_recognized', 'recurrence_not_recognized', 'empty_title', 'title_too_long', 'project_required']);
export type QuickAddBlockerCode = z.infer<typeof quickAddBlockerCodeSchema>;
export interface QuickAddCandidate { id: string; name: string }
export interface QuickAddResolution {
  kind: 'project' | 'section' | 'label' | 'assignee';
  start: number; end: number; text: string;
  status: 'resolved' | 'unknown' | 'ambiguous' | 'pending';
  id: string | null; name: string | null; candidates: QuickAddCandidate[];
}
export interface QuickAddBlocker { code: QuickAddBlockerCode; start: number; end: number; text: string }
export interface QuickAddResolved {
  resolutions: QuickAddResolution[];
  blockers: QuickAddBlocker[];
  projectId: string | null; sectionId: string | null; labelIds: string[]; assigneeActorId: string | null;
}

type Named = Extract<QuickAddToken, { kind: 'project' | 'section' | 'label' }>;
type Assignee = Extract<QuickAddToken, { kind: 'assignee' }>;
const same = (a: string, b: string) => foldText(a.trim()) === foldText(b.trim());

const resolution = (token: Named | Assignee, matches: readonly QuickAddCandidate[]): QuickAddResolution => {
  const [only] = matches;
  const status = matches.length === 1 ? 'resolved' : matches.length === 0 ? 'unknown' : 'ambiguous';
  return { kind: token.kind, start: token.start, end: token.end, text: token.text, status,
    id: status === 'resolved' && only ? only.id : null, name: status === 'resolved' && only ? only.name : null,
    candidates: status === 'ambiguous' ? [...matches] : [] };
};

const resolveSection = (token: Named, project: QuickAddResolution | null, projectMatches: QuickAddDirectory['projects'], directory: QuickAddDirectory, fallbackProjectId: string | null): QuickAddResolution => {
  const named = directory.sections.filter((candidate) => same(candidate.name, token.name));
  if (project === null || project.status === 'resolved') {
    const projectId = project ? project.id : fallbackProjectId;
    return resolution(token, named.filter((candidate) => candidate.projectId === projectId));
  }
  const scope = project.status === 'ambiguous' ? projectMatches.map((candidate) => candidate.id) : directory.projects.map((candidate) => candidate.id);
  const candidates = named.filter((candidate) => scope.includes(candidate.projectId)).map(({ id, name }) => ({ id, name }));
  return candidates.length === 0 ? resolution(token, []) : { ...resolution(token, []), status: 'pending', candidates };
};

const agentMatches = (directory: QuickAddDirectory, name: string) => directory.actors.filter((actor) => actor.kind === 'agent'
  && [actor.displayName, actor.hostLabel, actor.agentKind, actor.agentKind && actor.hostLabel ? `${actor.agentKind}@${actor.hostLabel}` : null]
    .some((candidate) => candidate !== null && same(candidate, name)));

export interface QuickAddDefaults { projectId?: string | null; sectionId?: string | null }

export const resolveQuickAdd = (parse: QuickAddParse, directory: QuickAddDirectory, selfActorId: string, defaults: QuickAddDefaults = {}): QuickAddResolved => {
  const resolutions: QuickAddResolution[] = [];
  const projectToken = parse.tokens.find((token): token is Named => token.kind === 'project');
  const projectMatches = projectToken ? directory.projects.filter((project) => same(project.name, projectToken.name) || project.key === projectToken.name.toUpperCase()) : [];
  const project = projectToken ? resolution(projectToken, projectMatches.map(({ id, name }) => ({ id, name }))) : null;
  if (project) resolutions.push(project);
  const defaultProjectId = projectToken ? null : directory.projects.find((candidate) => candidate.id === defaults.projectId)?.id ?? null;
  const fallbackProjectId = defaultProjectId ?? directory.projects.find((candidate) => candidate.isInbox)?.id ?? null;
  const sectionToken = parse.tokens.find((token): token is Named => token.kind === 'section');
  const section = sectionToken ? resolveSection(sectionToken, project, projectMatches, directory, fallbackProjectId) : null;
  const defaultSectionId = projectToken || sectionToken ? null
    : directory.sections.find((candidate) => candidate.id === defaults.sectionId && candidate.projectId === fallbackProjectId)?.id ?? null;
  if (section) resolutions.push(section);
  const labelIds: string[] = [];
  for (const token of parse.tokens) {
    if (token.kind !== 'label') continue;
    const label = resolution(token, directory.labels.filter((candidate) => same(candidate.name, token.name)));
    resolutions.push(label);
    if (label.id !== null && !labelIds.includes(label.id)) labelIds.push(label.id);
  }
  const assigneeToken = parse.tokens.find((token): token is Assignee => token.kind === 'assignee');
  const assignee = !assigneeToken ? null : assigneeToken.target.kind === 'me'
    ? resolution(assigneeToken, [{ id: selfActorId, name: 'me' }])
    : resolution(assigneeToken, agentMatches(directory, assigneeToken.target.name).map(({ id, displayName }) => ({ id, name: displayName })));
  if (assignee) resolutions.push(assignee);

  const blockers: QuickAddBlocker[] = resolutions.flatMap((entry) => entry.status === 'resolved' || entry.status === 'pending' ? []
    : [{ code: entry.status === 'unknown' ? 'unknown_name' : 'ambiguous_name', start: entry.start, end: entry.end, text: entry.text } as const]);
  if (parse.recurrence) blockers.push({ code: parse.recurrence.recognized ? 'recurrence_recognized' : 'recurrence_not_recognized', start: parse.recurrence.start, end: parse.recurrence.end, text: parse.recurrence.text });
  const whole = { start: 0, end: parse.originalText.length, text: parse.originalText };
  if (parse.title === '') blockers.push({ code: 'empty_title', ...whole });
  if (parse.title.length > TASK_TITLE_MAX) blockers.push({ code: 'title_too_long', ...whole });
  if (!projectToken && fallbackProjectId === null) blockers.push({ code: 'project_required', ...whole });
  return { resolutions, blockers: blockers.sort((a, b) => a.start - b.start), projectId: project?.id ?? defaultProjectId, sectionId: section?.id ?? defaultSectionId, labelIds, assigneeActorId: assignee?.id ?? null };
};

export const isOneOffBlocker = (code: QuickAddBlockerCode) => code === 'recurrence_recognized' || code === 'recurrence_not_recognized';
