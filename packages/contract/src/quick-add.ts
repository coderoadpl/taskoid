import { z } from 'zod';
import {
  catalogTextSchema, dateSpecSchema, encodePublicId, quickAddBlockerCodeSchema, quickAddLocaleSchema, quickAddMetadataSchema, quickAddReferenceInstantSchema, quickAddTokenSchema, quickAddWarningSchema,
  QUICK_ADD_TEXT_MAX, timezoneSchema, type QuickAddParse, type QuickAddResolved,
} from '@taskoid/domain';
import { actorIdSchema, epicIdSchema } from './epic-id.js';
import { labelIdSchema } from './label.js';
import { projectIdSchema } from './project.js';
import { sectionIdSchema } from './section.js';
import { taskWireSchema } from './task.js';
import { dryRunSchema } from './write.js';

export const quickAddInputSchema = z.object({
  text: catalogTextSchema.min(1).max(QUICK_ADD_TEXT_MAX).refine((text) => text.trim() !== '', 'Text must not be blank').meta({ pattern: '\\S' }),
  mode: z.enum(['preview', 'create']).default('preview'),
  referenceInstant: quickAddReferenceInstantSchema.optional().meta({ description: 'The instant relative dates are read from; defaults to the server clock.' }),
  timezone: timezoneSchema.optional().meta({ description: 'IANA zone for relative dates and times; defaults to the workspace timezone.' }),
  locale: quickAddLocaleSchema.optional().meta({ description: 'Recorded with the parse; both grammars always run. Defaults to the workspace locale.' }),
  acceptOneOff: z.boolean().default(false).meta({ description: 'Confirms that a recurrence (recognized or not) is created as a one-off task until recurring series ship.' }),
  projectId: projectIdSchema.optional().meta({ description: 'The project the task lands in when the text names no #project; defaults to the Inbox.' }),
  sectionId: sectionIdSchema.optional().meta({ description: 'The section of that default project when the text names neither #project nor /section.' }),
  epicId: epicIdSchema.optional().meta({ description: 'Links the created task to this open epic.' }),
}).strict();
export type QuickAddInput = z.input<typeof quickAddInputSchema>;

const spanFields = { start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), text: z.string() };
const quickAddResolutionSchema = z.object({
  kind: z.enum(['project', 'section', 'label', 'assignee']), ...spanFields, status: z.enum(['resolved', 'unknown', 'ambiguous', 'pending']).meta({ description: 'pending: the section exists in a candidate project and waits for the project to resolve.' }),
  id: z.string().nullable(), name: z.string().nullable(), candidates: z.array(z.object({ id: z.string(), name: z.string() })),
});
const quickAddDraftSchema = z.object({
  title: z.string(), projectId: projectIdSchema.nullable(), sectionId: sectionIdSchema.nullable(), labelIds: z.array(labelIdSchema),
  priority: z.number().int().min(1).max(4), due: dateSpecSchema.nullable(), deadline: dateSpecSchema.nullable(), start: dateSpecSchema.nullable(),
  durationMinutes: z.number().int().min(1).max(100000).nullable(), assigneeActorId: actorIdSchema.nullable(),
});
export const quickAddPreviewSchema = z.object({
  task: quickAddDraftSchema, tokens: z.array(quickAddTokenSchema), resolutions: z.array(quickAddResolutionSchema), warnings: z.array(quickAddWarningSchema),
  blockers: z.array(z.object({ code: quickAddBlockerCodeSchema, ...spanFields })), metadata: quickAddMetadataSchema,
});
export type QuickAddPreview = z.infer<typeof quickAddPreviewSchema>;
const quickAddCreatedSchema = z.object({ mode: z.literal('create'), task: taskWireSchema, preview: quickAddPreviewSchema });
export const quickAddOutputSchema = z.union([z.object({ mode: z.literal('preview'), preview: quickAddPreviewSchema }), quickAddCreatedSchema, dryRunSchema(quickAddCreatedSchema)]);
export type QuickAddOutput = z.infer<typeof quickAddOutputSchema>;

const RESOLUTION_PREFIX = { project: 'prj', section: 'sec', label: 'lbl', assignee: 'act' } as const;
export const quickAddPreviewToWire = (parse: QuickAddParse, resolved: QuickAddResolved): QuickAddPreview => quickAddPreviewSchema.parse({
  task: {
    title: parse.title, projectId: encodePublicId('prj', resolved.projectId), sectionId: encodePublicId('sec', resolved.sectionId),
    labelIds: resolved.labelIds.map((id) => encodePublicId('lbl', id)), priority: parse.priority ?? 4, due: parse.due, deadline: parse.deadline, start: parse.start,
    durationMinutes: parse.durationMinutes, assigneeActorId: encodePublicId('act', resolved.assigneeActorId),
  },
  tokens: parse.tokens, warnings: parse.warnings, blockers: resolved.blockers,
  resolutions: resolved.resolutions.map((entry) => ({ ...entry, id: encodePublicId(RESOLUTION_PREFIX[entry.kind], entry.id),
    candidates: entry.candidates.map((candidate) => ({ ...candidate, id: encodePublicId(RESOLUTION_PREFIX[entry.kind], candidate.id) })) })),
  metadata: { originalText: parse.originalText, tokens: parse.tokens, parserVersion: parse.parserVersion, locale: parse.locale, referenceInstant: parse.referenceInstant, timezone: parse.timezone },
});
