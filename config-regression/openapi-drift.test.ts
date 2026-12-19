import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { openApiDocumentSchema, serializeOpenApiDocument } from '@taskoid/contract';

import pkg from '../package.json' with { type: 'json' };
import { runProbe } from './probe-process.js';

const root = join(import.meta.dirname, '..');
const committed = join(root, 'packages/contract/openapi.json');
const GENERATOR_TIMEOUT_MS = 20_000;
const GENERATOR_RUNS = 5;

describe('OpenAPI drift gate', () => {
  it('keeps the committed document byte-identical to the release-versioned generator', () => {
    expect(readFileSync(committed, 'utf8'), 'Run pnpm run openapi:generate').toBe(serializeOpenApiDocument(pkg.version));
    expect(pkg.scripts.check).toContain('pnpm run openapi:check');
    expect(pkg.scripts['openapi:check']).toBe('tsx scripts/openapi.ts --check');
    expect(pkg.scripts['openapi:generate']).toBe('tsx scripts/openapi.ts');
  });

  it('fails the real check on a stale temporary document and regenerates deterministically', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'taskoid-openapi-'));
    const file = join(dir, 'openapi.json');
    const before = readFileSync(committed, 'utf8');
    const run = (...args: string[]) => runProbe(process.execPath, ['--import', 'tsx', 'scripts/openapi.ts', '--file', file, ...args], {
      cwd: root, timeout: GENERATOR_TIMEOUT_MS, encoding: 'utf8',
    });
    try {
      const missing = await run('--check');
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toContain('run pnpm run openapi:generate');
      expect(missing.stderr).not.toContain('ENOENT');
      const staleDocument = openApiDocumentSchema.parse(JSON.parse(before));
      staleDocument.info.version = 'stale';
      writeFileSync(file, `${JSON.stringify(staleDocument, null, 2)}\n`);
      const stale = await run('--check');
      expect(stale.status).not.toBe(0);
      expect(stale.stderr).toContain('run pnpm run openapi:generate');
      expect((await run()).status).toBe(0);
      const first = readFileSync(file, 'utf8');
      expect((await run()).status).toBe(0);
      expect(readFileSync(file, 'utf8')).toBe(first);
      expect(first).toBe(before);
      const fresh = await run('--check');
      expect(fresh.status).toBe(0);
      expect(fresh.stdout).toContain('OpenAPI drift check passed');
      expect(readFileSync(committed, 'utf8')).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, GENERATOR_RUNS * GENERATOR_TIMEOUT_MS + 10_000);
});
