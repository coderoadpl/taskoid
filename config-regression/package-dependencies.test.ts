import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runProbe } from './probe-process.js';

// The fixture prefix differs from the other probes': they plant into the same
// packages/*/src directories in parallel and would otherwise sweep each other's files.

const demoRoot = join(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

const APACHE_PACKAGES = ['domain', 'contract', 'client', 'auth-client', 'cli', 'mcp'];
const RULE = 'apache-packages-declare-their-dependencies';
const ROOT_ONLY_MODULE = 'pngjs';
const PROBE_PREFIX = '__aparch_pkgdeps_probe_';
const token = `${PROBE_PREFIX}${process.pid}_${Date.now()}__`;
const probeDir = (pkg: string) => join('packages', pkg, 'src', token);

type Expectation = 'rejected' | 'allowed';

interface Fixture {
  readonly pkg: string;
  readonly what: string;
  readonly expected: Expectation;
  readonly rel: string;
  readonly content: string;
}

const fixtures: Fixture[] = APACHE_PACKAGES.flatMap((pkg) => [
  {
    pkg,
    what: `production source importing the root-only ${ROOT_ONLY_MODULE}`,
    expected: 'rejected',
    rel: join(probeDir(pkg), 'root-only-probe.ts'),
    content: `import '${ROOT_ONLY_MODULE}';\n`,
  },
  {
    pkg,
    what: `a test importing the root-only ${ROOT_ONLY_MODULE}`,
    expected: 'allowed',
    rel: join(probeDir(pkg), 'root-only-probe.test.ts'),
    content: `import '${ROOT_ONLY_MODULE}';\n`,
  },
  {
    pkg,
    what: 'production source importing its declared zod',
    expected: 'allowed',
    rel: join(probeDir(pkg), 'declared-probe.ts'),
    content: "import 'zod';\n",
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

const violationsByFile = new Map<string, string[]>();

beforeAll(async () => {
  sweep();
  for (const fixture of fixtures) {
    const abs = join(demoRoot, fixture.rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, fixture.content, 'utf8');
  }

  const run = await runProbe(
    join(demoRoot, 'node_modules', '.bin', 'depcruise'),
    ['--output-type', 'json', ...APACHE_PACKAGES.map(probeDir)],
    { cwd: demoRoot, encoding: 'utf8', timeout: 115_000, maxBuffer: 32 * 1024 * 1024 },
  );
  const report: {
    summary: { violations: Array<{ from: string; rule: { name: string; severity: string } }> };
  } = JSON.parse(run.stdout);
  for (const violation of report.summary.violations) {
    if (violation.rule.severity !== 'error') continue;
    violationsByFile.set(violation.from, [
      ...(violationsByFile.get(violation.from) ?? []),
      violation.rule.name,
    ]);
  }
}, 120_000);

afterAll(() => {
  for (const pkg of APACHE_PACKAGES) rmSync(join(demoRoot, probeDir(pkg)), { recursive: true, force: true });
  sweep();
});

describe.each(fixtures)('packages/$pkg: $what', (fixture) => {
  it(`is ${fixture.expected} by ${RULE}`, () => {
    const rules = violationsByFile.get(fixture.rel.split('\\').join('/')) ?? [];
    if (fixture.expected === 'rejected') expect(rules).toContain(RULE);
    else expect(rules).not.toContain(RULE);
  });
});

describe('the probe premise holds', () => {
  it(`${ROOT_ONLY_MODULE} is declared by the root only, so Node resolves it from root node_modules`, () => {
    const declares = (manifestPath: string) => {
      const manifest: Record<string, Record<string, string> | undefined> = require(manifestPath);
      return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some(
        (field) => manifest[field]?.[ROOT_ONLY_MODULE] !== undefined,
      );
    };
    expect(declares(join(demoRoot, 'package.json'))).toBe(true);
    for (const pkg of APACHE_PACKAGES) {
      expect(declares(join(demoRoot, 'packages', pkg, 'package.json'))).toBe(false);
    }
  });

  it(`keeps ${RULE} an error`, () => {
    const config: { forbidden: Array<{ name: string; severity: string }> } = require(
      join(demoRoot, '.dependency-cruiser.cjs'),
    );
    expect(config.forbidden.find((rule) => rule.name === RULE)?.severity).toBe('error');
  });
});
