import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Linter } from 'eslint';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { runProbe } from './probe-process.js';

/**
 * Behavioral config-regression probes: they prove the lint/depcruise gates still
 * REJECT violations, so a silently-weakened config fails CI rather than passing.
 * Each probe writes a deliberately-illegal fixture into the real tree at a path
 * where the rule applies, runs the real linter, and asserts the specific ruleId
 * fires. All fixtures live under a per-run token dir and are always removed.
 */

const demoRoot = join(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

const token = `__aparch_probe_${process.pid}_${Date.now()}__`;
const coreDir = join('packages', 'domain', 'src', token);
const featureDir = join('web', 'src', 'features', token);
const webDir = join('web', 'src', token);
const dcDir = join('packages', 'domain', 'src', `${token}_dc`);
const featureCoreDir = join('web', 'src', 'features', `${token}_core`, 'core');
const layoutDir = join('web', 'src', 'components', 'layout', `${token}_layout`);
const clientDir = join('packages', 'client', 'src', token);
const liveModule = join('packages', 'client', 'src', 'live.ts');

const SWEEP_BASES = [
  join(demoRoot, 'packages', 'domain', 'src'),
  join(demoRoot, 'web', 'src'),
  join(demoRoot, 'web', 'src', 'features'),
  join(demoRoot, 'web', 'src', 'components', 'layout'),
  join(demoRoot, 'packages', 'client', 'src'),
];

const sweep = () => {
  for (const base of SWEEP_BASES) {
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('__aparch_probe_')) {
        rmSync(join(base, entry.name), { recursive: true, force: true });
      }
    }
  }
};

const fixtures = {
  as: {
    rel: join(coreDir, 'as-probe.ts'),
    content: 'export const forbidden = 1 as number;\n',
  },
  coreImportsAdapters: {
    rel: join(coreDir, 'adapters-probe.ts'),
    content: "import '../../../../server/adapters/db/client.js';\n",
  },
  restrictedImport: {
    rel: join(featureDir, 'axios-probe.ts'),
    content: "import 'axios';\n",
  },
  crossFeature: {
    rel: join(featureDir, 'cross-probe.ts'),
    content: "import '../todos/TodosPage.js';\n",
  },
  queryHook: {
    rel: join(featureDir, 'query-probe.tsx'),
    content:
      "import { useQuery } from '@tanstack/react-query';\n" +
      "import { actions } from '../../api.js';\n" +
      'export const probe = () => useQuery<number>(actions.me);\n',
  },
  sxLayout: {
    rel: join(featureDir, 'sx-probe.tsx'),
    content:
      "import { Box } from '@mui/material';\n" +
      "export const probe = () => <Box sx={{ color: 'red' }} />;\n",
  },
  // setQueryData is banned app-wide (not only in features/): a probe OUTSIDE
  // features/ proves the ban is not scoped to the feature tree.
  setQueryDataOutsideFeatures: {
    rel: join(webDir, 'set-query-data-probe.ts'),
    content:
      'export const write = (qc: { setQueryData: (k: unknown, v: unknown) => void }) =>\n' +
      "  qc.setQueryData(['probe'], 1);\n",
  },
  shellOutsideComposition: {
    rel: join(webDir, 'shell-import-probe.ts'),
    content: "import '../AppLayout.js';\n",
  },
  consoleOutsideBootstrap: {
    rel: join(webDir, 'console-probe.ts'),
    content: "console.log('x');\n",
  },
  webEventSource: {
    rel: join(webDir, 'event-source-probe.ts'),
    content: "export const probe = () => new EventSource('x');\n",
  },
  clientEventSource: {
    rel: join(clientDir, 'event-source-probe.ts'),
    content: "export const probe = () => new EventSource('x');\n",
  },
  clientWebSocket: {
    rel: join(clientDir, 'web-socket-probe.ts'),
    content: "export const probe = () => new WebSocket('x');\n",
  },
  webQualifiedStreams: {
    rel: join(webDir, 'qualified-stream-probe.ts'),
    content: "export const probe = () => [new globalThis.EventSource('x'), new window.WebSocket('x')];\n",
  },
  clientQualifiedStreams: {
    rel: join(clientDir, 'qualified-stream-probe.ts'),
    content: "export const probe = () => [new globalThis.EventSource('x'), new self.WebSocket('x')];\n",
  },
} satisfies Record<string, { rel: string; content: string }>;

const dcFixtures = [
  // react in core/domain fires the framework ban.
  { rel: join(dcDir, 'react-probe.ts'), content: "import 'react';\n" },
  // A non-zod external in core/domain fires the allow-list rule (and NOT the
  // framework deny-list, which does not list @tanstack/query-core).
  { rel: join(dcDir, 'query-core-probe.ts'), content: "import '@tanstack/query-core';\n" },
  // react inside an island core fires the depcruise purity mirror.
  { rel: join(featureCoreDir, 'react-probe.ts'), content: "import 'react';\n" },
  {
    rel: join(layoutDir, 'feature-probe.ts'),
    content: "import '../../../features/todos/TodosPage.js';\n",
  },
] satisfies Array<{ rel: string; content: string }>;

interface EslintMessage {
  ruleId: string | null;
  message: string;
}
interface EslintResult {
  filePath: string;
  messages: EslintMessage[];
}

const messagesByFixture = new Map<string, EslintMessage[]>();
const STDIN_PROBE = "export const probe = () => [new globalThis.EventSource('x'), new globalThis.WebSocket('x')];\n";
const stdinProbeFiles = [liveModule, join('web', 'src', 'api.ts')];
const stdinMessages = new Map<string, EslintMessage[]>();
const depcruiseRules = new Set<string>();

const write = (rel: string, content: string) => {
  const abs = join(demoRoot, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
  return abs;
};

const findMessage = (fixtureKey: keyof typeof fixtures, ruleId: string): EslintMessage | undefined =>
  (messagesByFixture.get(fixtures[fixtureKey].rel) ?? []).find((m) => m.ruleId === ruleId);

const PROBE_TIMEOUT_MS = 150_000;
const HOOK_MARGIN_MS = 30_000;
const hookBudget = (sequentialProbes: number): number => sequentialProbes * PROBE_TIMEOUT_MS + HOOK_MARGIN_MS;
const ESLINT_EXIT_CODES = [0, 1];
const eslintBin = join(demoRoot, 'node_modules', '.bin', 'eslint');
const depBin = join(demoRoot, 'node_modules', '.bin', 'depcruise');

const probeOptions = {
  cwd: demoRoot, encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024,
  env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=3072' },
} as const;

const killedProbeSchema = z.object({
  code: z.unknown(), signal: z.unknown(), killed: z.unknown(), stdout: z.string(), stderr: z.string(),
}).partial();

const probeError = (label: string, detail: string, output: { stdout: string; stderr: string }, cause: unknown): Error =>
  new Error([
    `${label} probe ${detail}`,
    `--- stderr (${String(output.stderr.length)} chars) ---`, output.stderr.slice(-4000),
    `--- stdout (${String(output.stdout.length)} chars) ---`, output.stdout.slice(-4000),
  ].join('\n'), { cause });

const runGateProbe = async <T>(
  label: string, command: string, args: readonly string[],
  { exitCodes, ...stdin }: { exitCodes?: readonly number[]; input?: string } = {},
): Promise<T> => {
  const startedAt = performance.now();
  const run = await runProbe(command, args, { ...probeOptions, ...stdin }).catch((error: unknown) => {
    const { code, signal, killed, stdout = '', stderr = String(error) } = killedProbeSchema.safeParse(error).data ?? {};
    const elapsed = Math.round(performance.now() - startedAt);
    throw probeError(
      label,
      `failed after ${String(elapsed)}ms: status=${String(code)} signal=${String(signal)} killed=${String(killed)} timeout=${String(PROBE_TIMEOUT_MS)}ms`,
      { stdout, stderr },
      error,
    );
  });
  if (exitCodes !== undefined && !exitCodes.includes(run.status)) {
    throw probeError(label, `exited ${String(run.status)}, expected one of ${exitCodes.join(', ')}`, run, undefined);
  }
  try {
    return JSON.parse(run.stdout);
  } catch (error) {
    throw probeError(label, `exited ${String(run.status)} without JSON on stdout`, run, error);
  }
};

beforeAll(async () => {
  sweep();

  const allFixtures = Object.values(fixtures);
  const eslintTargets = allFixtures.map((fixture) => write(fixture.rel, fixture.content));
  for (const fixture of dcFixtures) write(fixture.rel, fixture.content);

  const eslintResults = await runGateProbe<EslintResult[]>(
    'eslint', eslintBin, ['--format', 'json', ...eslintTargets, join(demoRoot, liveModule)], { exitCodes: ESLINT_EXIT_CODES },
  );
  for (const result of eslintResults) {
    if (result.filePath === join(demoRoot, liveModule)) messagesByFixture.set(liveModule, result.messages);
    for (const fixture of allFixtures) {
      if (result.filePath === join(demoRoot, fixture.rel)) {
        messagesByFixture.set(fixture.rel, result.messages);
      }
    }
  }

  const depReport = await runGateProbe<{ summary: { violations: Array<{ rule: { name: string } }> } }>(
    'depcruise', depBin, ['--output-type', 'json', dcDir, featureCoreDir, layoutDir],
  );
  for (const violation of depReport.summary.violations) depcruiseRules.add(violation.rule.name);
}, hookBudget(2));

afterAll(() => {
  rmSync(join(demoRoot, coreDir), { recursive: true, force: true });
  rmSync(join(demoRoot, featureDir), { recursive: true, force: true });
  rmSync(join(demoRoot, webDir), { recursive: true, force: true });
  rmSync(join(demoRoot, dcDir), { recursive: true, force: true });
  rmSync(join(demoRoot, 'web', 'src', 'features', `${token}_core`), {
    recursive: true,
    force: true,
  });
  rmSync(join(demoRoot, layoutDir), { recursive: true, force: true });
  rmSync(join(demoRoot, clientDir), { recursive: true, force: true });
  sweep();
});

describe('ESLint gate still rejects violations', () => {
  it('keeps the stateful app shell isolated from non-composition web modules', () => {
    expect(findMessage('shellOutsideComposition', 'boundaries/element-types')).toBeDefined();
  });
  it('bans `as` type assertions in core (AS_BAN via no-restricted-syntax)', () => {
    const message = findMessage('as', 'no-restricted-syntax');
    expect(message).toBeDefined();
    expect(message?.message).toContain('Type assertions');
  });

  it('bans restricted HTTP imports (axios) in web/src/features', () => {
    expect(findMessage('restrictedImport', 'no-restricted-imports')).toBeDefined();
  });

  it('bans cross-feature imports (boundaries/element-types, features are islands)', () => {
    const message = findMessage('crossFeature', 'boundaries/element-types');
    expect(message).toBeDefined();
    expect(message?.message).toContain('web-features');
  });

  it('bans explicit type arguments on useQuery in a feature (query-hook ban)', () => {
    const message = findMessage('queryHook', 'no-restricted-syntax');
    expect(message).toBeDefined();
    expect(message?.message).toContain('No explicit type arguments');
  });

  it('bans reserved sx keys in a web component (agentproofarch/sx-layout-only)', () => {
    const message = findMessage('sxLayout', 'agentproofarch/sx-layout-only');
    expect(message).toBeDefined();
    expect(message?.message).toContain('color');
  });

  it('bans core importing adapters (boundaries/element-types)', () => {
    const message = findMessage('coreImportsAdapters', 'boundaries/element-types');
    expect(message).toBeDefined();
    expect(message?.message).toContain('core-domain');
  });

  it('bans queryClient.setQueryData OUTSIDE features/ (app-wide, not feature-scoped)', () => {
    const message = findMessage('setQueryDataOutsideFeatures', 'no-restricted-syntax');
    expect(message).toBeDefined();
    expect(message?.message).toContain('optimistic.ts');
  });
});

describe('the one sanctioned EventSource stays the only one (ADR-0002)', () => {
  beforeAll(async () => {
    await Promise.all(stdinProbeFiles.map(async (rel) => {
      const results = await runGateProbe<EslintResult[]>(
        `eslint --stdin ${rel}`, eslintBin, ['--format', 'json', '--stdin', '--stdin-filename', join(demoRoot, rel)],
        { exitCodes: ESLINT_EXIT_CODES, input: `${readFileSync(join(demoRoot, rel), 'utf8')}\n${STDIN_PROBE}` },
      );
      stdinMessages.set(rel, results[0]?.messages ?? []);
    }));
  }, hookBudget(1));

  it('bans EventSource in web/src', () => {
    expect(findMessage('webEventSource', 'no-restricted-globals')).toBeDefined();
  });

  it('bans EventSource in packages/client/src outside live.ts', () => {
    expect(findMessage('clientEventSource', 'no-restricted-globals')?.message).toContain('ADR-0002');
  });

  it('keeps WebSocket banned in packages', () => {
    expect(findMessage('clientWebSocket', 'no-restricted-globals')).toBeDefined();
  });

  it('lets packages/client/src/live.ts open the stream', () => {
    const messages = messagesByFixture.get(liveModule);
    expect(messages).toBeDefined();
    expect(messages?.filter((message) => message.ruleId === 'no-restricted-globals')).toEqual([]);
  });

  const bannedNames = (messages: readonly EslintMessage[] | undefined) =>
    (messages ?? []).filter((message) => message.ruleId === 'no-restricted-globals').map((message) => /'(\w+)'/.exec(message.message)?.[1]).sort();

  it('bans the constructors reached through a global object in web/src and packages', () => {
    expect(bannedNames(messagesByFixture.get(fixtures.webQualifiedStreams.rel))).toEqual(['EventSource', 'WebSocket']);
    expect(bannedNames(messagesByFixture.get(fixtures.clientQualifiedStreams.rel))).toEqual(['EventSource', 'WebSocket']);
  });

  it('bans both qualified constructors in web/src/api.ts and only the WebSocket in live.ts', () => {
    expect(bannedNames(stdinMessages.get(join('web', 'src', 'api.ts')))).toEqual(['EventSource', 'WebSocket']);
    expect(bannedNames(stdinMessages.get(liveModule))).toEqual(['WebSocket']);
  });
});

describe('dependency-cruiser gate still rejects violations', () => {
  it('behavioral: react imported into core fires no-frameworks-in-core', () => {
    expect(depcruiseRules.has('no-frameworks-in-core')).toBe(true);
  });

  it('behavioral: a non-zod external in core/domain fires core-domain-only-zod (allow-list)', () => {
    expect(depcruiseRules.has('core-domain-only-zod')).toBe(true);
  });

  it('behavioral: react in an island core fires island-core-is-framework-agnostic (depcruise mirror)', () => {
    expect(depcruiseRules.has('island-core-is-framework-agnostic')).toBe(true);
  });

  it('behavioral: a layout importing a feature fires web-layouts-are-structure-only', () => {
    expect(depcruiseRules.has('web-layouts-are-structure-only')).toBe(true);
  });

  it('structural: every guarded rule is present with severity error', () => {
    const depConfig: { forbidden: Array<{ name: string; severity: string }> } = require(
      join(demoRoot, '.dependency-cruiser.cjs'),
    );
    const byName = new Map(depConfig.forbidden.map((rule) => [rule.name, rule.severity]));
    for (const name of [
      'no-circular',
      'no-frameworks-in-core',
      'core-domain-depends-on-nothing',
      'core-domain-only-zod',
      'core-server-pure',
      'adapters-never-import-apps',
      'web-never-server-side',
      'web-features-are-islands',
      'web-layouts-are-structure-only',
      'island-core-is-framework-agnostic',
      'vercel-and-neon-only-in-adapters',
    ]) {
      expect(byName.get(name)).toBe('error');
    }
  });
});

describe('custom plugin rules stay registered as errors', () => {
  const severityOf = (entry: Linter.RuleEntry | undefined): Linter.RuleSeverity | undefined => {
    if (entry === undefined) return undefined;
    if (Array.isArray(entry)) return entry[0];
    return entry;
  };

  it(
    'query-descriptors-only and sx-layout-only are errors on feature files',
    async () => {
      const config = await runGateProbe<Linter.Config>('eslint --print-config', eslintBin, [
        '--print-config', join('web', 'src', 'features', 'todos', 'TodosPage.tsx'),
      ], { exitCodes: [0] });
      const rules = config.rules ?? {};
      expect(severityOf(rules['agentproofarch/query-descriptors-only'])).toBe(2);
      expect(severityOf(rules['agentproofarch/sx-layout-only'])).toBe(2);
    },
    hookBudget(1),
  );

  it('sx-layout-baseline.json is empty (no tolerated debt to weaken behind)', () => {
    const baseline: unknown = JSON.parse(
      readFileSync(join(demoRoot, 'eslint-plugin-agentproofarch', 'sx-layout-baseline.json'), 'utf8'),
    );
    expect(baseline).toEqual({});
  });
});

describe('bootstrap console exception stays scoped', () => {
  it('reports no-console outside web/src/main.tsx', () => {
    expect(findMessage('consoleOutsideBootstrap', 'no-console')).toBeDefined();
  });
});
