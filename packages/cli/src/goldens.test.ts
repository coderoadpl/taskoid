import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { EXIT_CODE_BY_ERROR_CODE, problemSchema } from '@taskoid/contract';

import { program } from './program.js';

const goldensDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'goldens');
const goldenSchema = z.union([
  z.object({ argv: z.array(z.string()).min(1), exitCode: z.number().int(), stdout: z.unknown() }).strict(),
  z.object({ transport: z.literal('stdio'), argv: z.array(z.string()).min(1), stdin: z.array(z.unknown()).min(1), exitCode: z.number().int(), stdout: z.array(z.unknown()) }).strict(),
]);
const rpcIdSchema = z.object({ id: z.union([z.string(), z.number()]) });
const okEnvelopeSchema = z.object({ ok: z.literal(true), data: z.unknown(), idempotentReplayed: z.literal(true).optional() }).strict();

const goldens = readdirSync(goldensDir).filter((file) => file.endsWith('.json')).sort().map((file) => ({
  file,
  ...goldenSchema.parse(JSON.parse(readFileSync(join(goldensDir, file), 'utf8'))),
}));
const jsonGoldens = goldens.flatMap((golden) => 'transport' in golden ? [] : [golden]);
const stdioGoldens = goldens.flatMap((golden) => 'transport' in golden ? [golden] : []);

const takesValue = (command: Command, token: string): boolean => {
  const flag = token.split('=')[0];
  const option = command.options.find((candidate) => candidate.long === flag || candidate.short === flag);
  return option !== undefined && (option.required || option.optional) && !token.includes('=');
};

interface Resolved {
  path: string[];
  tokens: { command: Command; used: string }[];
  unmatched: boolean;
}

const resolve = (argv: readonly string[]): Resolved => {
  let current: Command = program;
  const resolved: Resolved = { path: [], tokens: [], unmatched: false };
  for (let i = 0; i < argv.length && current.commands.length > 0; i += 1) {
    const token = argv[i] ?? '';
    if (token.startsWith('-')) {
      if (takesValue(current, token) || takesValue(program, token)) i += 1;
      continue;
    }
    const next = current.commands.find((command) => command.name() === token || command.aliases().includes(token));
    if (next === undefined) {
      resolved.unmatched = true;
      break;
    }
    resolved.path.push(next.name());
    resolved.tokens.push({ command: next, used: token });
    current = next;
  }
  return resolved;
};

const leaves = (command: Command, prefix: string[] = []): string[][] =>
  command.commands.flatMap((child) => child.commands.length === 0 ? [[...prefix, child.name()]] : leaves(child, [...prefix, child.name()]));

const isBareStatus = ({ path, tokens, unmatched }: Resolved): boolean =>
  !unmatched && path.join(' ') === 'status-set' && tokens.length === 1 && tokens[0]?.used === 'status';

const isRunnable = (argv: readonly string[]): boolean => {
  const resolved = resolve(argv);
  return isBareStatus(resolved) || leaves(program).some((path) => path.join(' ') === resolved.path.join(' '));
};

const aliasesOf = (command: Command, prefix: string[] = []): string[] =>
  command.commands.flatMap((child) => [
    ...child.aliases().map((alias) => [...prefix, `${child.name()}|${alias}`].join(' ')),
    ...aliasesOf(child, [...prefix, child.name()]),
  ]);

const coverageGaps = (corpus: readonly (readonly string[])[]): { commands: string[]; aliases: string[] } => {
  const resolved = corpus.map((argv) => resolve(argv));
  const covered = new Set(resolved
    .filter(({ tokens }) => tokens.every((token) => token.used === token.command.name()))
    .map(({ path }) => path.join(' ')));
  const usedAliases = new Set(resolved.flatMap(({ tokens }) => tokens.flatMap((token, index) => token.used === token.command.name() ? [] : [
    [...tokens.slice(0, index).map((previous) => previous.command.name()), `${token.command.name()}|${token.used}`].join(' '),
  ])));
  return {
    commands: leaves(program).map((path) => path.join(' ')).filter((path) => !covered.has(path)),
    aliases: aliasesOf(program).filter((alias) => !usedAliases.has(alias)),
  };
};

describe('CLI golden corpus (NFR-17)', () => {
  it('every registered command has a golden under its canonical name, and every alias one of its own', () => {
    const gaps = coverageGaps(goldens.map((golden) => golden.argv));
    expect(gaps.commands, 'commands without a canonical golden (add a scenario step, then pnpm run cli:goldens:update)').toEqual([]);
    expect(gaps.aliases, 'aliases without a golden').toEqual([]);
  });

  it('an alias invocation does not cover its canonical command', () => {
    const withoutCanonical = goldens.map(({ argv }) => argv).filter((argv) =>
      resolve(argv).tokens.map(({ used }) => used).join(' ') !== 'label create');
    expect(withoutCanonical).toContainEqual(expect.arrayContaining(['label', 'add']));
    expect(coverageGaps(withoutCanonical)).toEqual({ commands: ['label create'], aliases: [] });
  });

  it('every golden runs a real command, in --json mode unless it pins a stdio transport', () => {
    for (const golden of goldens) {
      expect(isRunnable(golden.argv), golden.file).toBe(true);
    }
    for (const golden of jsonGoldens) expect(golden.argv, golden.file).toContain('--json');
  });

  it('a stdio golden answers every request once, by id, and exits 0', () => {
    expect(stdioGoldens.map((golden) => golden.file)).toContain('mcp.json');
    for (const golden of stdioGoldens) {
      const requested = golden.stdin.flatMap((message) => rpcIdSchema.safeParse(message).data?.id ?? []);
      expect(golden.stdout.map((message) => rpcIdSchema.parse(message).id), golden.file).toEqual(requested);
      expect(golden.exitCode, golden.file).toBe(0);
    }
  });

  it.each([
    [['--json', 'status'], true],
    [['--json', 'status', 'bogus'], false],
    [['--json', 'status', 'list'], true],
    [['--json', 'status-set', 'list'], true],
    [['--json', 'status-set'], false],
    [['--json', 'task'], false],
  ] as const)('treats %o as runnable: %s', (argv, runnable) => {
    expect(isRunnable(argv)).toBe(runnable);
  });

  it('every golden exit code is the taxonomy code of its envelope', () => {
    for (const golden of jsonGoldens) {
      const success = okEnvelopeSchema.safeParse(golden.stdout);
      if (success.success) {
        expect(golden.exitCode, golden.file).toBe(0);
        continue;
      }
      const problem = problemSchema.parse(golden.stdout);
      expect(golden.exitCode, golden.file).toBe(EXIT_CODE_BY_ERROR_CODE[problem.code]);
    }
  });

  it('the corpus pins a validation the server answers (400), not only ones the CLI raises itself', () => {
    const instances = jsonGoldens.flatMap((golden) => {
      const problem = problemSchema.safeParse(golden.stdout);
      return problem.success && problem.data.code === 'validation' ? [problem.data.instance] : [];
    });
    expect(instances).toContain('urn:taskoid:cli');
    expect(instances.some((instance) => instance.startsWith('/api/v1/')), instances.join(', ')).toBe(true);
  });

  it('the corpus covers exit codes 0, 2, 3, 4, 5 and 6', () => {
    const exitCodes = new Set(goldens.map((golden) => golden.exitCode));
    expect([0, 2, 3, 4, 5, 6].filter((code) => !exitCodes.has(code))).toEqual([]);
  });
});
