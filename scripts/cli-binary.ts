import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { inject } from 'postject';
import { z } from 'zod';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

export const CLI_BUNDLE = join(rootDir, 'packages/cli/dist/taskoid.cjs');
const CLI_BINARY = join(rootDir, 'dist', process.platform === 'win32' ? 'taskoid.exe' : 'taskoid');
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
// A hung binary must fail the gate instead of stalling it; generous next to the NFR-6 medians.
export const BINARY_RUN_TIMEOUT_MS = 15_000;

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

interface Spawned {
  stdout: string;
  stderr: string;
}

export const spawnChecked = (command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv; timeoutMs?: number; cwd?: string } = {}): Spawned => {
  const timeoutMs = options.timeoutMs ?? BINARY_RUN_TIMEOUT_MS;
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', env: { ...process.env, ...options.env }, ...(options.cwd === undefined ? {} : { cwd: options.cwd }) });
  if (result.error !== undefined && 'code' in result.error && result.error.code === 'ETIMEDOUT') {
    throw new Error(`${command} ${args.join(' ')} did not exit within ${String(timeoutMs)} ms:\n${result.stdout}${result.stderr}`);
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited ${String(result.status ?? result.signal)}:\n${result.stdout}${result.stderr}${String(result.error ?? '')}`);
  }
  return { stdout: result.stdout, stderr: result.stderr };
};

const cliVersion = (): string => z.object({ version: z.string() }).parse(JSON.parse(readFileSync(join(rootDir, 'packages/cli/package.json'), 'utf8'))).version;

// A plain Node copy answers `--version` with its own `v24.x`, so matching the CLI
// version proves the blob was injected and runs.
const verifyCliBinary = (binary: string): void => {
  const { stdout } = spawnChecked(binary, ['--version']);
  const expected = cliVersion();
  if (stdout.trim() !== expected) throw new Error(`${binary} --version printed ${JSON.stringify(stdout.trim())}, expected the CLI version ${expected}`);
};

export const buildCliBinary = async (outfile: string = CLI_BINARY, bundle?: string): Promise<string> => {
  const work = mkdtempSync(join(tmpdir(), 'taskoid-sea-'));
  try {
    const main = bundle ?? (await buildCliBundle(join(work, 'taskoid.cjs')));
    const blob = join(work, 'sea.blob');
    const config = join(work, 'sea-config.json');
    writeFileSync(config, JSON.stringify({ main, output: blob, disableExperimentalSEAWarning: true, useCodeCache: true }));
    spawnChecked(process.execPath, ['--experimental-sea-config', config], { timeoutMs: 120_000 });
    mkdirSync(dirname(outfile), { recursive: true });
    // Staged beside the output so the final rename stays on one filesystem and is atomic.
    const staged = join(dirname(outfile), `.${basename(outfile)}.${String(process.pid)}.${randomUUID()}.tmp`);
    try {
      copyFileSync(process.execPath, staged);
      chmodSync(staged, 0o755);
      const darwin = process.platform === 'darwin';
      if (darwin) spawnChecked('codesign', ['--remove-signature', staged]);
      await inject(staged, 'NODE_SEA_BLOB', readFileSync(blob), { sentinelFuse: SEA_FUSE, ...(darwin ? { machoSegmentName: 'NODE_SEA' } : {}) });
      if (darwin) spawnChecked('codesign', ['--sign', '-', staged]);
      verifyCliBinary(staged);
      renameSync(staged, outfile);
    } finally {
      rmSync(staged, { force: true });
    }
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

export const timeCommand = (command: string, args: readonly string[], runs: number, env: NodeJS.ProcessEnv = {}, timeoutMs: number = BINARY_RUN_TIMEOUT_MS): Timing => {
  const samplesMs: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const started = process.hrtime.bigint();
    spawnChecked(command, args, { env, timeoutMs });
    samplesMs.push(Math.round(Number(process.hrtime.bigint() - started) / 1e6));
  }
  return { medianMs: median(samplesMs), samplesMs };
};
