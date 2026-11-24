import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CLI_BUNDLE, buildCliBundle, median, timeCommand } from './cli-binary.js';

describe('median', () => {
  it('takes the middle sample, or the mean of the middle two', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(() => median([])).toThrow();
  });
});

describe('timeCommand', () => {
  it('records one sample per run and fails on a non-zero exit', () => {
    const timing = timeCommand(process.execPath, ['-e', ''], 3);
    expect(timing.samplesMs).toHaveLength(3);
    expect(timing.medianMs).toBeGreaterThanOrEqual(0);
    expect(() => timeCommand(process.execPath, ['-e', 'process.exit(4)'], 1)).toThrow(/exited 4/);
  });
});

describe('buildCliBundle', () => {
  it('builds a self-contained CommonJS bundle that answers --json version without tsx', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-bundle-'));
    try {
      const bundle = await buildCliBundle(join(dir, 'taskoid.cjs'));
      expect(readFileSync(bundle, 'utf8')).not.toMatch(/from ["']tsx|require\(["']tsx/);
      const result = spawnSync(process.execPath, [bundle, '--json', 'version'], { encoding: 'utf8', cwd: dir, env: { ...process.env, HOME: dir } });
      expect(result.status, result.stderr).toBe(0);
      const pkg = z.object({ version: z.string() }).parse(JSON.parse(readFileSync('packages/cli/package.json', 'utf8')));
      expect(JSON.parse(result.stdout)).toEqual({ ok: true, data: { name: 'taskoid', version: pkg.version } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is what the published bin runs', () => {
    const pkg = z.object({ bin: z.object({ taskoid: z.string() }), dependencies: z.record(z.string(), z.string()) })
      .parse(JSON.parse(readFileSync('packages/cli/package.json', 'utf8')));
    expect(readFileSync(join('packages/cli', pkg.bin.taskoid), 'utf8')).toContain('../dist/taskoid.cjs');
    expect(CLI_BUNDLE.endsWith(join('packages', 'cli', 'dist', 'taskoid.cjs'))).toBe(true);
    expect(pkg.dependencies).not.toHaveProperty('tsx');
  });
});
