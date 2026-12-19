import { spawn } from 'node:child_process';
import { isSea } from 'node:sea';
import type { Readable, Writable } from 'node:stream';

export const HOOK_INNER_ENV = 'TASKOID_HOOK_INNER';
export const HOOK_DEADLINE_ENV = 'TASKOID_HOOK_DEADLINE_EPOCH';
export const HOOK_DEFAULT_BUDGET_MS = 1000;
export const HOOK_HARD_LIMIT_MS = 1250;
const STDOUT_MAX_BYTES = 64 * 1024;
const STDIN_FORWARD_MAX_BYTES = 1024 * 1024 + 1;

interface HookSupervision {
  deadlineAtMs: number;
  deadlineEpoch: number;
  fallbackOutput: string;
}

export interface HookInvocation {
  harness: string;
  event: string;
  json: boolean;
  outboxDir: string | undefined;
  budgetMs: number;
  origin: string | undefined;
  apiUrl: string | undefined;
  workspace: string | undefined;
  tenant: string | undefined;
}

type GlobalValue = 'origin' | 'apiUrl' | 'workspace' | 'tenant';
type HookValue = 'outboxDir' | 'budgetMs';

const GLOBAL_VALUE_FLAGS = new Map<string, GlobalValue | null>([
  ['--origin', 'origin'], ['--api-url', 'apiUrl'], ['--workspace', 'workspace'], ['--tenant', 'tenant'],
  ['--idempotency-key', null], ['--actor', null], ['--session', null],
]);
const HOOK_VALUE_FLAGS = new Map<string, HookValue>([['--outbox-dir', 'outboxDir'], ['--budget-ms', 'budgetMs']]);
const ROOT_FLAGS = new Set(['--json', '--quiet', '--dry-run', '-h', '--help', '-V', '--version']);

const flagName = (token: string): string => {
  const equals = token.indexOf('=');
  return token.startsWith('--') && equals > 2 ? token.slice(0, equals) : token;
};
const isRootFlag = (token: string): boolean => ROOT_FLAGS.has(token) || GLOBAL_VALUE_FLAGS.has(flagName(token));

const hookBudget = (raw: string | undefined): number | null => {
  if (raw === undefined) return HOOK_DEFAULT_BUDGET_MS;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 && value <= HOOK_DEFAULT_BUDGET_MS ? value : null;
};

export const parseHookInvocation = (argv: readonly string[]): HookInvocation | null => {
  const tokens = argv.slice(2);
  const positionals: string[] = [];
  const globals: Partial<Record<GlobalValue, string>> = {};
  const hook: Partial<Record<HookValue, string>> = {};
  let json = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (token === '--') {
      positionals.push(...tokens.slice(index + 1));
      break;
    }
    if (token.length < 2 || !token.startsWith('-')) {
      positionals.push(token);
      continue;
    }
    if (token === '--json') {
      json = true;
      continue;
    }
    if (token === '--quiet') continue;
    const name = flagName(token);
    const inline = name === token ? undefined : token.slice(name.length + 1);
    const globalKey = GLOBAL_VALUE_FLAGS.get(name);
    const hookKey = positionals[0] === 'hook' ? HOOK_VALUE_FLAGS.get(name) : undefined;
    if (globalKey === undefined && hookKey === undefined) return null;
    let value = inline;
    if (value === undefined) {
      value = tokens[index + 1];
      index += 1;
      if (value === undefined || (hookKey !== undefined && isRootFlag(value))) return null;
    }
    if (globalKey !== undefined && globalKey !== null) globals[globalKey] = value;
    if (hookKey !== undefined) hook[hookKey] = value;
  }
  const [command, harness, event, ...extra] = positionals;
  if (command !== 'hook' || harness === undefined || event === undefined || extra.length > 0) return null;
  const budgetMs = hookBudget(hook.budgetMs);
  const valid = budgetMs !== null && hook.outboxDir !== '';
  return {
    harness, event, json,
    outboxDir: valid ? hook.outboxDir : undefined,
    budgetMs: valid ? budgetMs : HOOK_DEFAULT_BUDGET_MS,
    origin: globals.origin, apiUrl: globals.apiUrl, workspace: globals.workspace, tenant: globals.tenant,
  };
};

const innerArgs = (): string[] => isSea() ? process.argv.slice(2) : [...process.execArgv, ...process.argv.slice(1)];

export const forwardStdin = (source: Readable, target: Writable, maxBytes = STDIN_FORWARD_MAX_BYTES): void => {
  let forwarded = 0;
  let stopped = false;
  const resume = (): void => { source.resume(); };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    source.off('data', onData);
    target.off('drain', resume);
    source.pause();
    target.end();
  };
  const onData = (chunk: Buffer): void => {
    const room = maxBytes - forwarded;
    forwarded += chunk.length;
    if (chunk.length >= room) {
      target.write(chunk.subarray(0, room));
      stop();
      return;
    }
    if (!target.write(chunk)) source.pause();
  };
  source.on('data', onData);
  target.on('drain', resume);
  source.once('end', stop);
  source.once('error', stop);
};

const superviseHook = ({ deadlineAtMs, deadlineEpoch, fallbackOutput }: HookSupervision): void => {
  const child = spawn(process.execPath, innerArgs(), {
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, [HOOK_INNER_ENV]: '1', [HOOK_DEADLINE_ENV]: String(deadlineEpoch) },
  });
  const chunks: Buffer[] = [];
  let size = 0;
  let finished = false;

  const killGroup = (): void => {
    try {
      if (child.pid === undefined) child.kill('SIGKILL');
      else process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  };
  const finish = (output: string): void => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    killGroup();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    process.stdin.destroy();
    if (output === '') process.exit(0);
    process.stdout.write(output, () => process.exit(0));
    setTimeout(() => process.exit(0), 50);
  };
  const timer = setTimeout(() => { finish(fallbackOutput); }, Math.max(0, Math.floor(deadlineAtMs - performance.now())));

  process.stdout.on('error', () => process.exit(0));
  child.on('error', () => { finish(fallbackOutput); });
  child.on('exit', killGroup);
  child.on('close', () => {
    const collected = Buffer.concat(chunks).toString('utf8');
    finish(size > STDOUT_MAX_BYTES || collected.trim() === '' ? fallbackOutput : collected);
  });
  child.stdout.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size <= STDOUT_MAX_BYTES) chunks.push(chunk);
  });
  child.stderr.resume();
  child.stdin.on('error', () => undefined);
  if (process.stdin.isTTY) {
    child.stdin.end();
    return;
  }
  forwardStdin(process.stdin, child.stdin);
};

export const hookHardBudgetMs = (budgetMs: number, processAgeMs: number): number =>
  Math.max(0, Math.min(budgetMs, HOOK_HARD_LIMIT_MS - Math.ceil(processAgeMs)));

export const superviseHookInvocation = (invocation: HookInvocation): void => {
  const processAgeMs = performance.now();
  const hardBudgetMs = hookHardBudgetMs(invocation.budgetMs, processAgeMs);
  const fallback = { ok: true, data: { harness: invocation.harness, event: invocation.event, action: 'failed', error: 'Timeout' } };
  superviseHook({
    deadlineAtMs: processAgeMs + hardBudgetMs, deadlineEpoch: Date.now() + hardBudgetMs,
    fallbackOutput: invocation.json ? `${JSON.stringify(fallback, null, 2)}\n` : '',
  });
};

export const trySuperviseHook = (argv: readonly string[] = process.argv): boolean => {
  if (process.env[HOOK_INNER_ENV] === '1') return false;
  const invocation = parseHookInvocation(argv);
  if (invocation === null) return false;
  superviseHookInvocation(invocation);
  return true;
};
