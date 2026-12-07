import { z } from 'zod';
import { err, ok, type Result } from './result.js';
import { validation, type AppError } from './errors.js';
import { isT3InternalUri, T3_INTERNAL_URI_MESSAGE, workLogIdentityTextSchema, workLogT3IdSchema, workLogTextSchema } from './work-log.js';
import { parseT3ThreadUrl } from './work-log-open.js';

type Env = Readonly<Record<string, string | undefined>>;
export interface T3ThreadCapture { t3ThreadId: string; t3EnvironmentId?: string }

const present = (value: string | undefined) => (value === undefined || value.trim() === '' ? undefined : value.trim());

const t3Id = (name: string, value: string): Result<string, AppError> => {
  if (isT3InternalUri(value)) return err(validation(`${name}: ${T3_INTERNAL_URI_MESSAGE}`));
  return workLogT3IdSchema.safeParse(value).success ? ok(value) : err(validation(`${name} is not a valid T3 id`));
};

export const captureT3Thread = (env: Env): Result<T3ThreadCapture | null, AppError> => {
  const thread = present(env['T3CODE_THREAD_ID']);
  const environment = present(env['T3CODE_ENVIRONMENT_ID']);
  if (thread === undefined) return ok(null);
  const link = parseT3ThreadUrl(thread);
  if (link) return ok({ t3ThreadId: link.threadId, t3EnvironmentId: link.environmentId });
  const threadId = t3Id('T3CODE_THREAD_ID', thread);
  if (!threadId.ok) return threadId;
  if (environment === undefined) return ok({ t3ThreadId: threadId.value });
  const environmentId = t3Id('T3CODE_ENVIRONMENT_ID', environment);
  return environmentId.ok ? ok({ t3ThreadId: threadId.value, t3EnvironmentId: environmentId.value }) : environmentId;
};

const pathSchema = workLogTextSchema(4096);
const antigravityPayloadSchema = z.looseObject({
  conversationId: z.string().optional(), conversation_id: z.string().optional(),
  workspaceRoot: z.string().optional(), cwd: z.string().optional(), repoRoot: z.string().optional(),
});

export interface AntigravityCapture { nativeSessionId: string; cwd?: string; repoRoot?: string }

export const captureAntigravitySession = (payload: unknown, env: Env): Result<AntigravityCapture, AppError> => {
  const parsed = antigravityPayloadSchema.safeParse(payload ?? {});
  if (!parsed.success) return err(validation('The Antigravity hook payload must be a JSON object'));
  const { data } = parsed;
  const conversationId = present(data.conversationId) ?? present(data.conversation_id) ?? present(env['ANTIGRAVITY_CONVERSATION_ID']);
  if (conversationId === undefined) return err(validation('No Antigravity conversation id (payload conversationId or ANTIGRAVITY_CONVERSATION_ID)'));
  if (!workLogIdentityTextSchema.safeParse(conversationId).success) return err(validation('The Antigravity conversation id is not valid'));
  const cwd = present(data.cwd);
  const workspace = present(data.workspaceRoot) ?? present(data.repoRoot);
  const valid = (value: string | undefined) => (value !== undefined && pathSchema.safeParse(value).success ? value : undefined);
  const capturedCwd = valid(cwd);
  const repoRoot = valid(workspace);
  return ok({ nativeSessionId: conversationId, ...(capturedCwd ? { cwd: capturedCwd } : {}), ...(repoRoot ? { repoRoot } : {}) });
};
