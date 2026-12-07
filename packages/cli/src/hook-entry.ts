import { homedir, hostname } from 'node:os';
import { resolve } from 'node:path';

import { ok } from '@taskoid/domain';
import { z } from 'zod';

import { readConfigQuietly } from './config.js';
import { readProcessStdin, runHook } from './hook.js';
import { defaultOutboxDir } from './hook-outbox.js';
import { HOOK_DEADLINE_ENV, HOOK_HARD_LIMIT_MS, HOOK_INNER_ENV, type HookInvocation } from './hook-supervisor.js';
import { emit } from './output.js';

const HOOK_EXIT_GRACE_MS = 100;
const hookDeadlineSchema = z.coerce.number().int().positive();

export const runHookInvocation = async (invocation: HookInvocation): Promise<void> => {
  const { harness, event, json } = invocation;
  const inner = process.env[HOOK_INNER_ENV] === '1';
  const deadlineEpoch = inner ? hookDeadlineSchema.safeParse(process.env[HOOK_DEADLINE_ENV]) : null;
  const budgetMs = deadlineEpoch?.success === true
    ? Math.max(0, Math.min(invocation.budgetMs, deadlineEpoch.data - Date.now() - HOOK_EXIT_GRACE_MS))
    : Math.max(0, Math.min(invocation.budgetMs, HOOK_HARD_LIMIT_MS - HOOK_EXIT_GRACE_MS - performance.now()));
  if (!inner) setTimeout(() => process.exit(0), budgetMs + HOOK_EXIT_GRACE_MS / 2).unref();
  const outboxDir = invocation.outboxDir === undefined ? defaultOutboxDir(process.env, homedir()) : resolve(invocation.outboxDir);
  try {
    const result = await runHook({
      harness, event, outboxDir, budgetMs,
      origin: invocation.origin ?? invocation.apiUrl,
      workspace: invocation.workspace ?? invocation.tenant,
    }, {
      env: process.env, cwd: process.cwd(), hostname: hostname(), now: Date.now, monotonic: () => performance.now(),
      loadConfig: readConfigQuietly, readStdin: readProcessStdin,
    });
    if (json) {
      emit(ok({
        harness, event, action: result.action, reason: result.reason, queued: result.queued, flushed: result.flushed,
        dropped: result.dropped, pending: result.pending, hookOutput: result.output,
      }), true, () => '');
    } else if (result.output !== null) {
      process.stdout.write(`${JSON.stringify(result.output)}\n`);
    }
  } catch (error) {
    if (json) emit(ok({ harness, event, action: 'failed', error: error instanceof Error ? error.name : 'Error' }), true, () => '');
  }
  process.exitCode = 0;
};
