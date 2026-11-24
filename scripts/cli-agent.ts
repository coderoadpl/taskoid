import { z } from 'zod';

import { problemSchema, type Problem } from '@taskoid/contract';

import { fail, run, tsxBin, type Run } from './smoke-cli.js';

export interface CliAgentOptions {
  readonly baseUrl: string;
  readonly tenant: string;
  readonly home: string;
  readonly echo?: (line: string) => void;
}

export interface CliAgent {
  readonly ok: <T extends z.ZodType>(args: readonly string[], schema: T, label?: string) => Promise<z.infer<T>>;
  readonly problem: (args: readonly string[], exitCode: number, code: string, label?: string) => Promise<Problem>;
}

const shellQuote = (arg: string): string => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`);

const SECRET_FLAGS = new Set(['--password', '--current-password', '--new-password']);

export const DEMO_CREDENTIAL = { email: 'demo@taskoid.test', password: 'demo-taskoid-1234' } as const;

const assertNoSecretInArgv = (args: readonly string[]): void => {
  args.forEach((arg, index) => {
    if (index > 0 && SECRET_FLAGS.has(args[index - 1] ?? '') && arg !== DEMO_CREDENTIAL.password) {
      fail(`refusing to pass ${args[index - 1] ?? ''} on a command line, where the process list shows it; only the published demo password may go there`);
    }
  });
};
const SECRET_KEYS = new Set(['token', 'accessToken', 'refreshToken', 'password']);

export const displayCommand = (args: readonly string[]): string =>
  ['taskoid', '--json', ...args.map((arg, index) => (index > 0 && SECRET_FLAGS.has(args[index - 1] ?? '') ? '<redacted>' : arg))].map(shellQuote).join(' ');

export const redactSecrets = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, SECRET_KEYS.has(key) && typeof field === 'string' ? '<redacted>' : redactSecrets(field)]));
};

const parseJson = (result: Run, label: string): unknown => {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return fail(`${label}: stdout was not one JSON envelope (exit ${String(result.code)}).\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
};

export const createCliAgent = ({ baseUrl, tenant, home, echo }: CliAgentOptions): CliAgent => {
  const invoke = async (args: readonly string[]): Promise<{ result: Run; json: unknown }> => {
    assertNoSecretInArgv(args);
    const result = await run(tsxBin, ['packages/cli/src/main.ts', '--json', '--api-url', baseUrl, '--tenant', tenant, ...args], { HOME: home });
    const json = parseJson(result, displayCommand(args));
    if (echo) {
      echo(`$ ${displayCommand(args)}`);
      echo(`# exit ${String(result.code)}`);
      echo(JSON.stringify(redactSecrets(json), null, 2));
    }
    return { result, json };
  };
  return {
    ok: async (args, schema, label = displayCommand(args)) => {
      const { result, json } = await invoke(args);
      if (result.code !== 0) fail(`${label}: expected exit 0, got ${String(result.code)}.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
      const envelope = z.object({ ok: z.literal(true), data: z.unknown() }).safeParse(json);
      if (!envelope.success) return fail(`${label}: expected an ok envelope, got ${result.stdout}`);
      const data = schema.safeParse(envelope.data.data);
      if (!data.success) return fail(`${label}: the ok envelope does not match the contract: ${data.error.message}`);
      return data.data;
    },
    problem: async (args, exitCode, code, label = displayCommand(args)) => {
      const { result, json } = await invoke(args);
      if (result.code !== exitCode) fail(`${label}: expected exit ${String(exitCode)}, got ${String(result.code)}.\nstdout: ${result.stdout}`);
      const parsed = problemSchema.safeParse(json);
      if (!parsed.success || parsed.data.code !== code) return fail(`${label}: expected a "${code}" problem, got ${result.stdout}`);
      return parsed.data;
    },
  };
};
