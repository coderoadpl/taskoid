import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runProbe } from './probe-process.js';

const root = join(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const token = `__aparch_probe_jobs_${process.pid}_${Date.now()}__`;
const fixtures = {
  coreLibrary: { rel: join('server', 'core', token, 'queue-library.ts'), content: "import 'pg-boss';\n" },
  appReach: { rel: join('server', 'app', token, 'queue-reach.ts'), content: "import '../../adapters/jobs/queue.js';\n" },
  dbReach: { rel: join('server', 'adapters', 'db', token, 'outbox-reach.ts'), content: "import '../../jobs/outbox.js';\n" },
  inside: { rel: join('server', 'adapters', 'jobs', token, 'inside.ts'), content: "import 'pg-boss';\nimport '../queue.js';\n" },
} as const;
const violations = new Map<string, Set<string>>();

beforeAll(async () => {
  for (const fixture of Object.values(fixtures)) {
    mkdirSync(dirname(join(root, fixture.rel)), { recursive: true });
    writeFileSync(join(root, fixture.rel), fixture.content, 'utf8');
  }
  const run = await runProbe(join(root, 'node_modules', '.bin', 'depcruise'), ['--output-type', 'json', ...Object.values(fixtures).map((fixture) => dirname(fixture.rel))], {
    cwd: root, encoding: 'utf8', timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
  });
  const report: { summary: { violations: Array<{ from: string; rule: { name: string } }> } } = JSON.parse(run.stdout);
  for (const violation of report.summary.violations) {
    const rules = violations.get(violation.from) ?? new Set<string>();
    rules.add(violation.rule.name);
    violations.set(violation.from, rules);
  }
}, 35_000);

afterAll(() => {
  for (const fixture of Object.values(fixtures)) rmSync(join(root, dirname(fixture.rel)), { recursive: true, force: true });
});

const rulesFor = (key: keyof typeof fixtures) => violations.get(fixtures[key].rel.split('\\').join('/')) ?? new Set<string>();

describe('ADR-0011 queue confinement (depcruise)', () => {
  it('rejects a queue library outside server/adapters/jobs', () => {
    expect(rulesFor('coreLibrary').has('queue-library-only-in-adapters-jobs')).toBe(true);
  });

  it('rejects reaching the queue adapter from anywhere but the composition root and the write pipeline', () => {
    expect(rulesFor('appReach').has('jobs-adapter-only-from-composition')).toBe(true);
    expect(rulesFor('dbReach').has('jobs-adapter-only-from-composition')).toBe(true);
  });

  it('allows the queue library and queue code inside server/adapters/jobs', () => {
    expect(rulesFor('inside').has('queue-library-only-in-adapters-jobs')).toBe(false);
    expect(rulesFor('inside').has('jobs-adapter-only-from-composition')).toBe(false);
  });

  it('keeps both rules registered as errors', () => {
    const config: { forbidden: Array<{ name: string; severity: string }> } = require(join(root, '.dependency-cruiser.cjs'));
    const severity = new Map(config.forbidden.map((rule) => [rule.name, rule.severity]));
    expect(severity.get('queue-library-only-in-adapters-jobs')).toBe('error');
    expect(severity.get('jobs-adapter-only-from-composition')).toBe('error');
  });
});
