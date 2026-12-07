import { z } from 'zod';

const configTextSchema = z.string().trim().min(1).max(500);
const configIdSchema = z.string().trim().min(1).max(200);

const taskoidJsonOriginSchema = z.url().refine(
  (value) => URL.canParse(value) && new URL(value).origin === value,
  'origin must be a canonical URL origin such as https://taskoid.example',
);

const taskoidJsonAskedAtSchema = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);

const taskoidJsonRouteSchema = z.strictObject({
  projectId: configIdSchema,
  label: configTextSchema,
  description: z.string().trim().min(1).max(2000).optional(),
});
export type TaskoidJsonRoute = z.infer<typeof taskoidJsonRouteSchema>;

const declinedSchema = z.strictObject({
  version: z.literal(1),
  declined: z.literal(true),
  askedAt: taskoidJsonAskedAtSchema,
});

const projectSchema = z.strictObject({
  version: z.literal(1),
  origin: taskoidJsonOriginSchema.optional(),
  workspaceId: configIdSchema,
  mode: z.literal('project'),
  projectId: configIdSchema,
  displayName: configTextSchema.optional(),
  defaultLabelIds: z.array(configIdSchema).max(50).optional(),
});

const sharedSchema = z.strictObject({
  version: z.literal(1),
  origin: taskoidJsonOriginSchema.optional(),
  workspaceId: configIdSchema,
  mode: z.literal('shared'),
  routes: z.array(taskoidJsonRouteSchema).min(1).max(100),
});

export const taskoidJsonSchema = z.union([declinedSchema, projectSchema, sharedSchema]);
export type TaskoidJson = z.infer<typeof taskoidJsonSchema>;

const taskoidJsonBranch = (raw: unknown): typeof declinedSchema | typeof projectSchema | typeof sharedSchema => {
  if (typeof raw !== 'object' || raw === null) return projectSchema;
  if ('declined' in raw) return declinedSchema;
  return 'mode' in raw && raw.mode === 'shared' ? sharedSchema : projectSchema;
};

export const safeParseTaskoidJson = (raw: unknown): z.ZodSafeParseResult<TaskoidJson> => taskoidJsonBranch(raw).safeParse(raw);
