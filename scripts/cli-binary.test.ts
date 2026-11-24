import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CLI_BUNDLE, buildCliBinary, buildCliBundle, median, spawnChecked, timeCommand } from './cli-binary.js';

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

  it('kills a command that outlives its per-invocation timeout', () => {
    const started = Date.now();
    expect(() => timeCommand(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], 1, {}, 300)).toThrow(/did not exit within 300 ms/);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(spawnChecked(process.execPath, ['-e', 'console.log("hi")']).stdout).toBe('hi\n');
  });
});

describe('buildCliBinary', () => {
  it('leaves the previous artifact in place and no staged file behind when the built binary fails verification', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-sea-'));
    try {
      const outfile = join(dir, 'taskoid');
      writeFileSync(outfile, 'previous artifact');
      const notTheCli = join(dir, 'not-the-cli.cjs');
      writeFileSync(notTheCli, 'console.log("not the cli")');
      await expect(buildCliBinary(outfile, notTheCli)).rejects.toThrow(/expected the CLI version/);
      expect(readFileSync(outfile, 'utf8')).toBe('previous artifact');
      expect(readdirSync(dir).sort()).toEqual(['not-the-cli.cjs', 'taskoid']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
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
});

describe('the packed npm artifact', () => {
  it('packs from a clean bundle step and its bin answers --version with no workspace dependency left', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-pack-'));
    try {
      const pkg = z.object({ version: z.string() }).parse(JSON.parse(readFileSync('packages/cli/package.json', 'utf8')));
      rmSync(CLI_BUNDLE, { force: true });
      spawnChecked('pnpm', ['pack', '--pack-destination', dir], { cwd: 'packages/cli', timeoutMs: 120_000 });
      const tarball = readdirSync(dir).find((file) => file.endsWith('.tgz'));
      expect(tarball).toBeDefined();
      const unpacked = join(dir, 'unpacked');
      mkdirSync(unpacked);
      spawnChecked('tar', ['-xzf', join(dir, tarball ?? ''), '-C', unpacked]);
      const manifest = z.object({ bin: z.object({ taskoid: z.string() }), dependencies: z.record(z.string(), z.string()) })
        .parse(JSON.parse(readFileSync(join(unpacked, 'package', 'package.json'), 'utf8')));
      expect(Object.keys(manifest.dependencies).filter((name) => name.startsWith('@taskoid/') || name === 'tsx')).toEqual([]);
      expect(Object.values(manifest.dependencies).filter((spec) => spec.startsWith('workspace:'))).toEqual([]);
      const home = join(dir, 'home');
      mkdirSync(home);
      const run = spawnChecked(process.execPath, [join(unpacked, 'package', manifest.bin.taskoid), '--version'], { cwd: home, env: { HOME: home } });
      expect(run.stdout.trim()).toBe(pkg.version);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
