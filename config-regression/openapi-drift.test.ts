import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { openApiDocumentSchema, serializeOpenApiDocument } from '@taskoid/contract';

import pkg from '../package.json' with { type: 'json' };
import { describeProbe, probeBudget, runDiagnosedProbe } from './probe-process.js';

const root = join(import.meta.dirname, '..');
const committed = join(root, 'packages/contract/openapi.json');
const GENERATOR_RUNS = 5;

describe('OpenAPI drift gate', () => {
  it('keeps the committed document byte-identical to the release-versioned generator', () => {
    expect(readFileSync(committed, 'utf8'), 'Run pnpm run openapi:generate').toBe(serializeOpenApiDocument(pkg.version));
    expect(pkg.scripts.check).toContain('pnpm run openapi:check');
    expect(pkg.scripts['openapi:check']).toBe('tsx scripts/openapi.ts --check');
    expect(pkg.scripts['openapi:generate']).toBe('tsx scripts/openapi.ts');
  });

  it('fails the real check on a stale temporary document and regenerates deterministically', async () => {
    const before = readFileSync(committed, 'utf8');
    const dir = mkdtempSync(join(tmpdir(), 'taskoid-openapi-'));
    const file = join(dir, 'openapi.json');
    const run = (label: string, ...args: string[]) => runDiagnosedProbe(
      `openapi ${label}`, process.execPath, ['--import', 'tsx', 'scripts/openapi.ts', '--file', file, ...args], { cwd: root, exitCodes: [0, 1] },
    );
    const report = (probe: Awaited<ReturnType<typeof run>>): string => describeProbe(probe, 'returned');
    try {
      const missing = await run('missing --check', '--check');
      expect(missing.status, report(missing)).toBe(1);
      expect(missing.stderr, report(missing)).toContain('run pnpm run openapi:generate');
      expect(missing.stderr, report(missing)).not.toContain('ENOENT');
      const staleDocument = openApiDocumentSchema.parse(JSON.parse(before));
      staleDocument.info.version = 'stale';
      writeFileSync(file, `${JSON.stringify(staleDocument, null, 2)}\n`);
      const stale = await run('stale --check', '--check');
      expect(stale.status, report(stale)).toBe(1);
      expect(stale.stderr, report(stale)).toContain('run pnpm run openapi:generate');
      const generated = await run('generate');
      expect(generated.status, report(generated)).toBe(0);
      const first = readFileSync(file, 'utf8');
      const regenerated = await run('regenerate');
      expect(regenerated.status, report(regenerated)).toBe(0);
      expect(readFileSync(file, 'utf8')).toBe(first);
      expect(first).toBe(before);
      const fresh = await run('fresh --check', '--check');
      expect(fresh.status, report(fresh)).toBe(0);
      expect(fresh.stdout, report(fresh)).toContain('OpenAPI drift check passed');
      expect(readFileSync(committed, 'utf8')).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, probeBudget(GENERATOR_RUNS));
});
