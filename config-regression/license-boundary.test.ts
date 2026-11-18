import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Behavioral probe for the license boundary (PRD §11.1, US-002): an Apache-2.0
 * package under packages/ never imports the AGPL server, whether by relative
 * path or by package name, and both enforcers (ESLint boundaries and
 * dependency-cruiser) must reject it independently. Fixtures are planted inside
 * every Apache package under a per-run token dir and always removed; the prefix
 * differs from gates.test.ts's so the two probes, which share packages/domain/src
 * and run in parallel, never sweep each other's fixtures.
 */

const demoRoot = join(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

const APACHE_PACKAGES = ['domain', 'contract', 'client', 'auth-client', 'cli'];
const PROBE_PREFIX = '__aparch_license_probe_';
const token = `${PROBE_PREFIX}${process.pid}_${Date.now()}__`;
const probeDir = (pkg: string) => join('packages', pkg, 'src', token);

interface Fixture {
  readonly pkg: string;
  readonly via: 'path' | 'name';
  readonly rel: string;
  readonly content: string;
}

const fixtures: Fixture[] = APACHE_PACKAGES.flatMap((pkg) => [
  {
    pkg,
    via: 'path',
    rel: join(probeDir(pkg), 'server-path-probe.ts'),
    content: "import '../../../../server/core/ports.js';\n",
  },
  {
    pkg,
    via: 'name',
    rel: join(probeDir(pkg), 'server-name-probe.ts'),
    content: "import '@taskoid/server/core/ports.js';\n",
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

beforeAll(() => {
  sweep();
  for (const fixture of fixtures) {
    const abs = join(demoRoot, fixture.rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, fixture.content, 'utf8');
  }

  const eslintRun = spawnSync(
    join(demoRoot, 'node_modules', '.bin', 'eslint'),
    ['--format', 'json', ...fixtures.map((fixture) => join(demoRoot, fixture.rel))],
    { cwd: demoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  const eslintResults: EslintResult[] = JSON.parse(eslintRun.stdout);
  for (const result of eslintResults) {
    const errors = result.messages.filter((message) => message.severity === 2);
    eslintRules.set(
      result.filePath,
      errors.flatMap((message) => (message.ruleId === null ? [] : [message.ruleId])),
    );
  }

  const depRun = spawnSync(
    join(demoRoot, 'node_modules', '.bin', 'depcruise'),
    ['--output-type', 'json', ...APACHE_PACKAGES.map(probeDir)],
    { cwd: demoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  const depReport: {
    summary: { violations: Array<{ from: string; rule: { name: string; severity: string } }> };
  } = JSON.parse(depRun.stdout);
  for (const violation of depReport.summary.violations) {
    if (violation.rule.severity !== 'error') continue;
    depcruiseRules.set(violation.from, [...(depcruiseRules.get(violation.from) ?? []), violation.rule.name]);
  }
}, 120_000);

afterAll(() => {
  for (const pkg of APACHE_PACKAGES) rmSync(join(demoRoot, probeDir(pkg)), { recursive: true, force: true });
  sweep();
});

const BOUNDARY_RULES = ['boundaries/element-types', 'boundaries/external'];

describe.each(fixtures)('packages/$pkg importing server/ by $via', (fixture) => {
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
  it('dependency-cruiser keeps the Apache → AGPL ban and the unresolvable ban', () => {
    const depConfig: { forbidden: Array<{ name: string; severity: string }> } = require(
      join(demoRoot, '.dependency-cruiser.cjs'),
    );
    const byName = new Map(depConfig.forbidden.map((rule) => [rule.name, rule.severity]));
    expect(byName.get('apache-packages-never-import-agpl')).toBe('error');
    expect(byName.get('not-to-unresolvable')).toBe('error');
  });
});
