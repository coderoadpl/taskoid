import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { describeProbe, probeBudget, runDiagnosedProbe } from './probe-process.js';

// Plants into a scratch workspace linked to the real installed closure, so the
// real tree and lockfile are never touched.

const demoRoot = join(import.meta.dirname, '..');
const realClient = join(demoRoot, 'packages', 'client');
const tsxBin = join(demoRoot, 'node_modules', '.bin', 'tsx');
const checkScript = join(demoRoot, 'scripts', 'license-check.ts');

const manifestSchema = z.looseObject({ dependencies: z.record(z.string(), z.string()) });

interface Planted {
  readonly name: string;
  readonly license: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly nested?: readonly Planted[];
}

const writePackage = (nodeModules: string, planted: Planted): void => {
  const dir = join(nodeModules, planted.name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: planted.name,
      version: '1.0.0',
      license: planted.license,
      dependencies: planted.dependencies ?? {},
    }),
  );
  for (const child of planted.nested ?? []) writePackage(join(dir, 'node_modules'), child);
};

const scratchWorkspace = (base: string, planted: readonly Planted[]): string => {
  const root = join(base, `workspace-${String(readdirSync(base).length)}`);
  const client = join(root, 'packages', 'client');
  const nodeModules = join(client, 'node_modules');
  mkdirSync(nodeModules, { recursive: true });
  copyFileSync(join(realClient, 'LICENSE'), join(client, 'LICENSE'));
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(realClient, 'package.json'), 'utf8')));
  const dependencies = { ...manifest.dependencies };
  for (const pkg of planted) dependencies[pkg.name] = '1.0.0';
  writeFileSync(join(client, 'package.json'), JSON.stringify({ ...manifest, dependencies }));
  for (const entry of readdirSync(join(realClient, 'node_modules'))) {
    if (entry !== '.bin') symlinkSync(join(realClient, 'node_modules', entry), join(nodeModules, entry));
  }
  for (const pkg of planted) writePackage(nodeModules, pkg);
  return root;
};

const CHECK_RUNS = 3;

const runCheck = (label: string, root: string) =>
  runDiagnosedProbe(label, tsxBin, [checkScript, '--root', root], { cwd: demoRoot, exitCodes: [0, 1] });

const report = (probe: Awaited<ReturnType<typeof runCheck>>): string => describeProbe(probe, 'returned');

let base = '';
let clean: Awaited<ReturnType<typeof runCheck>>;
let directGpl: Awaited<ReturnType<typeof runCheck>>;
let transitiveSspl: Awaited<ReturnType<typeof runCheck>>;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'license-allow-list-probe-'));
  clean = await runCheck('license-check clean', scratchWorkspace(base, []));
  directGpl = await runCheck(
    'license-check direct GPL',
    scratchWorkspace(base, [{ name: 'aparch-probe-gpl', license: 'GPL-3.0-only' }]),
  );
  transitiveSspl = await runCheck(
    'license-check transitive SSPL',
    scratchWorkspace(base, [
      {
        name: 'aparch-probe-permissive',
        license: 'MIT',
        dependencies: { 'aparch-probe-sspl': '1.0.0' },
        nested: [{ name: 'aparch-probe-sspl', license: 'SSPL-1.0' }],
      },
    ]),
  );
}, probeBudget(CHECK_RUNS));

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('license allow-list gate still rejects copyleft in an Apache package', () => {
  it('passes the real packages/client closure (the probe is not vacuously red)', () => {
    expect(clean.stdout + clean.stderr, report(clean)).toContain('license-check: OK');
    expect(clean.status, report(clean)).toBe(0);
  });

  it('fails on a planted direct GPL dependency', () => {
    expect(directGpl.status, report(directGpl)).toBe(1);
    expect(directGpl.stdout + directGpl.stderr, report(directGpl)).toContain(
      '@taskoid/client@0.0.0 > aparch-probe-gpl@1.0.0: license GPL-3.0-only is not on the allow-list',
    );
  });

  it('fails on a planted transitive SSPL dependency and names the chain', () => {
    expect(transitiveSspl.status, report(transitiveSspl)).toBe(1);
    expect(transitiveSspl.stdout + transitiveSspl.stderr, report(transitiveSspl)).toContain(
      '@taskoid/client@0.0.0 > aparch-probe-permissive@1.0.0 > aparch-probe-sspl@1.0.0: license SSPL-1.0',
    );
  });
});
