import { z } from 'zod';
import { catalogNameSchema, catalogTextSchema } from './catalog-validation.js';
import { newLabelSchema } from './label.js';
import { newProjectSchema } from './project.js';
import { err, ok, type Result } from './result.js';
import { newTaskSchema } from './task.js';

export const QUICK_WINS_EXTERNAL_SOURCE = 'quick-wins' as const;
export const QUICK_WINS_KEY_PREFIX = 'quick-wins:v1:' as const;
export const QUICK_WINS_BULK_MAX_OPS = 50 as const;
const QUICK_WINS_BUCKET_COUNT = 4 as const;

export const quickWinsNameKey = (value: string): string =>
  value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');

export const quickWinsProjectSourceKey = (key: string): string =>
  `${QUICK_WINS_KEY_PREFIX}project:${key.trim().toUpperCase()}`;

export const quickWinsLabelSourceKey = (name: string): string =>
  `${QUICK_WINS_KEY_PREFIX}label:${quickWinsNameKey(name)}`;

export const quickWinsTaskSourceKey = (clientItemId: string): string =>
  `${QUICK_WINS_KEY_PREFIX}task:${clientItemId}`;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

export const formatQuickWinsJsonPath = (segments: readonly PropertyKey[]): string => {
  let out = '$';
  for (const segment of segments) {
    if (typeof segment === 'number') out += `[${String(segment)}]`;
    else if (typeof segment === 'string' && IDENTIFIER.test(segment)) out += `.${segment}`;
    else out += `[${JSON.stringify(String(segment))}]`;
  }
  return out;
};

const PLACEHOLDER_SYNTAX = /^\{\{.*\}\}$|^\$\{.*\}$|^<.*>$/u;
const PUBLIC_PROJECT_ID = /^prj_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/u;
const PUBLIC_SECTION_ID = /^sec_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/u;
const PUBLIC_STATUS_ID = /^sts_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/u;
const PUBLIC_LABEL_ID = /^lbl_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/u;
const PUBLIC_TASK_ID = /^tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/u;
const PUBLIC_EPIC_ID = /^epc_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/u;
const PUBLIC_ACTOR_ID = /^act_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/u;
const PROJECT_KEY = /^[A-Z]{2,6}$/u;

export const isPublicProjectId = (value: string): boolean => PUBLIC_PROJECT_ID.test(value);
export const isPublicStatusId = (value: string): boolean => PUBLIC_STATUS_ID.test(value);
export const isPublicLabelId = (value: string): boolean => PUBLIC_LABEL_ID.test(value);

const noPlaceholder = (value: string): boolean => !PLACEHOLDER_SYNTAX.test(value.trim());

const projectRefSchema = catalogTextSchema.trim().superRefine((value, ctx) => {
  if (!noPlaceholder(value)) {
    ctx.addIssue({ code: 'custom', message: `Unsupported placeholder "${value}"; use a Taskoid project ID (prj_...) or uppercase project key (2–6 letters)` });
    return;
  }
  if (!PUBLIC_PROJECT_ID.test(value) && !PROJECT_KEY.test(value)) {
    ctx.addIssue({ code: 'custom', message: `Project reference "${value}" must be a Taskoid project ID (prj_...) or uppercase project key (2–6 letters)` });
  }
});

const statusRefSchema = catalogNameSchema(40).refine(
  noPlaceholder,
  'Unsupported placeholder in statusId; use a Taskoid status ID (sts_...) or status name',
);

const labelRefSchema = catalogNameSchema(60).refine(
  noPlaceholder,
  'Unsupported placeholder in labelIds; use a Taskoid label ID (lbl_...) or label name',
);

const bucketLabelNameSchema = catalogNameSchema(60).refine(
  (value) => noPlaceholder(value) && !PUBLIC_LABEL_ID.test(value),
  'Bucket label must be a label name, not a placeholder or raw public ID',
);

const quickWinsProjectInputSchema = newProjectSchema.extend({
  parentId: projectRefSchema.nullable().default(null),
}).strict();

const quickWinsTaskInputSchema = newTaskSchema.extend({
  parentId: z.string().regex(PUBLIC_TASK_ID, 'Invalid public task id').nullable().default(null),
  epicId: z.string().regex(PUBLIC_EPIC_ID, 'Invalid public epic id').nullable().optional(),
  projectId: projectRefSchema.optional(),
  statusId: statusRefSchema.optional(),
  sectionId: z.string().regex(PUBLIC_SECTION_ID, 'Invalid public section id').nullable().default(null),
  labelIds: z.array(labelRefSchema).max(100).default([]),
  assigneeActorId: z.string().regex(PUBLIC_ACTOR_ID, 'Invalid public actor id').nullable().default(null),
}).strict();

const clientItemIdSchema = catalogTextSchema.min(1).max(100).refine(
  (value) => value.trim().length > 0,
  'clientItemId must not be blank',
);

const quickWinsBulkOpSchema = z.strictObject({
  clientItemId: clientItemIdSchema,
  op: z.literal('create', 'Only "create" operations are allowed in quick-wins import; existing tasks are never mutated'),
  input: quickWinsTaskInputSchema,
});

const quickWinsBulkBatchSchema = z.strictObject({
  mode: z.enum(['atomic', 'partial']).default('partial'),
  ops: z.array(quickWinsBulkOpSchema)
    .min(1, 'Bulk payload batch must contain at least 1 operation')
    .max(QUICK_WINS_BULK_MAX_OPS, `Bulk payload batch exceeds the maximum of ${String(QUICK_WINS_BULK_MAX_OPS)} operations`),
});

export interface QuickWinsValidationError {
  path: string;
  message: string;
}

const rawRecordSchema = z.record(z.string(), z.unknown());

interface FileIssue {
  path: (string | number)[];
  message: string;
}

const record = (input: unknown) => rawRecordSchema.safeParse(input).data ?? {};
const array = (input: unknown): readonly unknown[] => Array.isArray(input) ? input : [];

// A structural error on one row suppresses Zod's root refinement. Keep duplicate
// diagnostics for the other rows in that case, using the same rules as on success.
const crossFieldIssues = (raw: unknown): FileIssue[] => {
  const issues: FileIssue[] = [];
  const unique = (kind: string, keyOf: (text: string) => string) => {
    const seen = new Map<string, string>();
    return (text: unknown, path: FileIssue['path']) => {
      if (typeof text !== 'string' || text.trim() === '') return;
      const key = keyOf(text);
      const first = seen.get(key);
      if (first === undefined) seen.set(key, formatQuickWinsJsonPath(path));
      else issues.push({ path, message: `Duplicate ${kind} "${text}" (first seen at ${first})` });
    };
  };
  const labels = () => unique('label', quickWinsNameKey);
  const project = unique('project key', (key) => key);
  const label = labels();
  const bucket = labels();
  const clientItem = unique('clientItemId', (key) => key);
  const externalRef = unique('external reference', (key) => key);
  const file = record(raw);
  array(file['projects']).forEach((item, i) => project(record(item)['key'], ['projects', i, 'key']));
  array(file['labels']).forEach((item, i) => label(record(item)['name'], ['labels', i, 'name']));
  array(file['bucketLabels']).forEach((item, i) => bucket(item, ['bucketLabels', i]));
  for (const [bi, batch] of array(file['taskoidPayload']).entries()) {
    for (const [oi, item] of array(record(batch)['ops']).entries()) {
      const op = record(item);
      const path = ['taskoidPayload', bi, 'ops', oi];
      const cid = op['clientItemId'];
      clientItem(cid, [...path, 'clientItemId']);
      const input = record(op['input']);
      const taskLabel = labels();
      array(input['labelIds']).forEach((ref, i) => taskLabel(ref, [...path, 'input', 'labelIds', i]));
      for (const [ri, value] of array(input['externalRefs']).entries()) {
        const ref = record(value);
        const field = [...path, 'input', 'externalRefs', ri];
        if (typeof ref['source'] !== 'string' || typeof ref['id'] !== 'string') continue;
        externalRef(JSON.stringify([ref['source'], ref['id']]), field);
        if (ref['source'] === QUICK_WINS_EXTERNAL_SOURCE && ref['id'] !== cid && typeof cid === 'string') {
          issues.push({ path: [...field, 'id'], message: `External ref for "${QUICK_WINS_EXTERNAL_SOURCE}" must match clientItemId "${cid}"` });
        }
      }
    }
  }
  return issues;
};

export const quickWinsFileSchema = z.strictObject({
  projects: z.array(quickWinsProjectInputSchema).default([]),
  labels: z.array(newLabelSchema).default([]),
  bucketLabels: z.array(bucketLabelNameSchema).length(
    QUICK_WINS_BUCKET_COUNT,
    `bucketLabels must contain exactly ${String(QUICK_WINS_BUCKET_COUNT)} bucket labels`,
  ),
  taskoidPayload: z.array(quickWinsBulkBatchSchema).min(
    1,
    'taskoidPayload must contain at least one POST /api/v1/tasks/bulk request body',
  ),
}).superRefine((file, ctx) => {
  for (const issue of crossFieldIssues(file)) ctx.addIssue({ code: 'custom', ...issue });
});

export type QuickWinsFile = z.output<typeof quickWinsFileSchema>;

const flattenZodIssues = (issues: readonly z.core.$ZodIssue[]): QuickWinsValidationError[] =>
  issues.flatMap((issue): QuickWinsValidationError[] => {
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        path: formatQuickWinsJsonPath([...issue.path, key]),
        message: `Unknown field "${key}"`,
      }));
    }
    if (issue.code === 'invalid_union') {
      const nestedUnknown = issue.errors.flatMap((branch) =>
        branch.flatMap((sub) => (sub.code === 'unrecognized_keys'
          ? sub.keys.map((key) => ({
              path: formatQuickWinsJsonPath([...issue.path, ...sub.path, key]),
              message: `Unknown field "${key}"`,
            }))
          : [])));
      if (nestedUnknown.length > 0) return nestedUnknown;
    }
    return [{ path: formatQuickWinsJsonPath(issue.path), message: issue.message }];
  });

export const parseQuickWinsFile = (raw: unknown): Result<QuickWinsFile, QuickWinsValidationError[]> => {
  const parsed = quickWinsFileSchema.safeParse(raw);
  if (parsed.success) return ok(parsed.data);
  const combined = [...flattenZodIssues(parsed.error.issues), ...crossFieldIssues(raw).map(({ path, message }) => ({ path: formatQuickWinsJsonPath(path), message }))];
  const seen = new Set<string>();
  const unique: QuickWinsValidationError[] = [];
  for (const issue of combined) {
    const fingerprint = `${issue.path}\0${issue.message}`;
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    unique.push(issue);
  }
  return err(unique);
};
