import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { inject } from 'postject';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

export const CLI_BUNDLE = join(rootDir, 'packages/cli/dist/taskoid.cjs');
export const CLI_BINARY = join(rootDir, 'dist', process.platform === 'win32' ? 'taskoid.exe' : 'taskoid');
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

// CommonJS, not ESM: Node 24 SEA only runs a CommonJS main script.
export const buildCliBundle = async (outfile: string = CLI_BUNDLE): Promise<string> => {
  await build({
    entryPoints: [join(rootDir, 'packages/cli/src/main.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    minify: true,
    legalComments: 'eof',
    banner: { js: '#!/usr/bin/env node' },
    logLevel: 'warning',
  });
  chmodSync(outfile, 0o755);
  return outfile;
};

const runOrThrow = (command: string, args: string[]): void => {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${String(result.status)}):\n${result.stdout}${result.stderr}${String(result.error ?? '')}`);
  }
};

export const buildCliBinary = async (outfile: string = CLI_BINARY, bundle?: string): Promise<string> => {
  const work = mkdtempSync(join(tmpdir(), 'taskoid-sea-'));
  try {
    const main = bundle ?? (await buildCliBundle(join(work, 'taskoid.cjs')));
    const blob = join(work, 'sea.blob');
    const config = join(work, 'sea-config.json');
    writeFileSync(config, JSON.stringify({ main, output: blob, disableExperimentalSEAWarning: true, useCodeCache: true }));
    runOrThrow(process.execPath, ['--experimental-sea-config', config]);
    mkdirSync(dirname(outfile), { recursive: true });
    rmSync(outfile, { force: true });
    copyFileSync(process.execPath, outfile);
    chmodSync(outfile, 0o755);
    const darwin = process.platform === 'darwin';
    if (darwin) runOrThrow('codesign', ['--remove-signature', outfile]);
    await inject(outfile, 'NODE_SEA_BLOB', readFileSync(blob), { sentinelFuse: SEA_FUSE, ...(darwin ? { machoSegmentName: 'NODE_SEA' } : {}) });
    if (darwin) runOrThrow('codesign', ['--sign', '-', outfile]);
    return outfile;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

export const median = (samples: readonly number[]): number => {
  if (samples.length === 0) throw new Error('median of no samples');
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

export interface Timing {
  medianMs: number;
  samplesMs: number[];
}

export const timeCommand = (command: string, args: readonly string[], runs: number, env: NodeJS.ProcessEnv = {}): Timing => {
  const samplesMs: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const started = process.hrtime.bigint();
    const result = spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, ...env } });
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    if (result.status !== 0) {
      throw new Error(`${command} ${args.join(' ')} exited ${String(result.status)}:\n${result.stdout}${result.stderr}`);
    }
    samplesMs.push(Math.round(elapsed));
  }
  return { medianMs: median(samplesMs), samplesMs };
};
