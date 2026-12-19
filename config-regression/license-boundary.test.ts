import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runProbe } from './probe-process.js';

// The fixture prefix differs from gates.test.ts's: both probes plant into
// packages/domain/src in parallel and would otherwise sweep each other's files.

const demoRoot = join(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

const APACHE_PACKAGES = ['domain', 'contract', 'client', 'auth-client', 'cli', 'mcp'];
const PROBE_PREFIX = '__aparch_license_probe_';
const token = `${PROBE_PREFIX}${process.pid}_${Date.now()}__`;
const probeDir = (pkg: string) => join('packages', pkg, 'src', token);

interface Fixture {
  readonly pkg: string;
  readonly target: string;
  readonly rel: string;
  readonly content: string;
}

const fixtures: Fixture[] = APACHE_PACKAGES.flatMap((pkg) => [
  {
    pkg,
    target: 'server/ by path',
    rel: join(probeDir(pkg), 'server-path-probe.ts'),
    content: "import '../../../../server/core/ports.js';\n",
  },
  {
    pkg,
    target: 'server/ by name',
    rel: join(probeDir(pkg), 'server-name-probe.ts'),
    content: "import '@taskoid/server/core/ports.js';\n",
  },
  {
    pkg,
    target: 'the FSL-covered scripts/',
    rel: join(probeDir(pkg), 'scripts-path-probe.ts'),
    content: "import '../../../../scripts/license-policy.js';\n",
  },
  {
    pkg,
    target: 'the FSL-covered root package.json',
    rel: join(probeDir(pkg), 'root-manifest-probe.ts'),
    content:
      "import manifest from '../../../../package.json' with { type: 'json' };\n\nexport const version = manifest.version;\n",
  },
  {
    pkg,
    target: 'the FSL-covered scripts/ from a JavaScript file',
    rel: join(probeDir(pkg), 'scripts-path-probe.js'),
    content: "import '../../../../scripts/license-policy.js';\n",
  },
  {
    pkg,
    target: 'the FSL-covered root package.json from a JavaScript file',
    rel: join(probeDir(pkg), 'root-manifest-probe.js'),
    content:
      "import manifest from '../../../../package.json' with { type: 'json' };\n\nexport const version = manifest.version;\n",
  },
]);

const sweep = () => {
  for (const pkg of APACHE_PACKAGES) {
    const src = join(demoRoot, 'packages', pkg, 'src');
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(PROBE_PREFIX)) {
        rmSync(join(src, entry.name), { recursive: true, force: true });
      }
    }
  }
};

interface EslintResult {
  filePath: string;
  messages: Array<{ ruleId: string | null; severity: number; message: string }>;
}

const eslintRules = new Map<string, string[]>();
const depcruiseRules = new Map<string, string[]>();

const PROBE_TIMEOUT_MS = 150_000;
const probeOptions = {
  cwd: demoRoot, encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024,
  env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=3072' },
} as const;

const parsedStdout = <T>(probe: string, run: { status: number; stdout: string; stderr: string }): T => {
  try {
    return JSON.parse(run.stdout);
  } catch (error) {
    throw new Error(
      `${probe} exited ${String(run.status)} without JSON on stdout\n--- stderr ---\n${run.stderr}\n--- stdout ---\n${run.stdout.slice(-4000)}`,
      { cause: error },
    );
  }
};

beforeAll(async () => {
  sweep();
  for (const fixture of fixtures) {
    const abs = join(demoRoot, fixture.rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, fixture.content, 'utf8');
  }

  const eslintRun = await runProbe(
    join(demoRoot, 'node_modules', '.bin', 'eslint'),
    ['--format', 'json', ...fixtures.map((fixture) => join(demoRoot, fixture.rel))],
    probeOptions,
  );
  const eslintResults = parsedStdout<EslintResult[]>('eslint', eslintRun);
  for (const result of eslintResults) {
    const errors = result.messages.filter((message) => message.severity === 2);
    eslintRules.set(
      result.filePath,
      errors.flatMap((message) => (message.ruleId === null ? [] : [message.ruleId])),
    );
  }

  const depRun = await runProbe(
    join(demoRoot, 'node_modules', '.bin', 'depcruise'),
    ['--output-type', 'json', ...APACHE_PACKAGES.map(probeDir)],
    probeOptions,
  );
  const depReport = parsedStdout<{
    summary: { violations: Array<{ from: string; rule: { name: string; severity: string } }> };
  }>('depcruise', depRun);
  for (const violation of depReport.summary.violations) {
    if (violation.rule.severity !== 'error') continue;
    depcruiseRules.set(violation.from, [...(depcruiseRules.get(violation.from) ?? []), violation.rule.name]);
  }
}, 2 * PROBE_TIMEOUT_MS + 30_000);

afterAll(() => {
  for (const pkg of APACHE_PACKAGES) rmSync(join(demoRoot, probeDir(pkg)), { recursive: true, force: true });
  sweep();
});

const BOUNDARY_RULES = ['boundaries/element-types', 'boundaries/external', 'boundaries/no-unknown'];

describe.each(fixtures)('packages/$pkg importing $target', (fixture) => {
  it('ESLint rejects it with a boundaries error', () => {
    const rules = eslintRules.get(join(demoRoot, fixture.rel)) ?? [];
    expect(rules.some((rule) => BOUNDARY_RULES.includes(rule))).toBe(true);
  });

  it('dependency-cruiser rejects it with apache-packages-never-import-agpl', () => {
    expect(depcruiseRules.get(fixture.rel.split('\\').join('/'))).toContain(
      'apache-packages-never-import-agpl',
    );
  });
});

describe('the license-boundary rules stay configured as errors', () => {
  it('dependency-cruiser keeps the Apache package path ban and the unresolvable ban', () => {
    const depConfig: { forbidden: Array<{ name: string; severity: string }> } = require(
      join(demoRoot, '.dependency-cruiser.cjs'),
    );
    const byName = new Map(depConfig.forbidden.map((rule) => [rule.name, rule.severity]));
    expect(byName.get('apache-packages-never-import-agpl')).toBe('error');
    expect(byName.get('not-to-unresolvable')).toBe('error');
  });
});

describe('FSL-covered paths outside server/ and web/', () => {
  it.each(fixtures.filter((fixture) => !fixture.target.startsWith('server/')))(
    'ESLint rejects packages/$pkg importing $target as an unknown element',
    (fixture) => {
      expect(eslintRules.get(join(demoRoot, fixture.rel))).toContain('boundaries/no-unknown');
    },
  );
});
