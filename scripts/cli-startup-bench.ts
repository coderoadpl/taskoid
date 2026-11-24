import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCliBinary, buildCliBundle, spawnChecked, timeCommand, type Timing } from './cli-binary.js';
import { startSeededServer } from './seeded-stack.js';
import { rootDir } from './smoke-cli.js';

const RUNS = Number(process.env['BENCH_RUNS'] ?? '10');
const work = mkdtempSync(join(tmpdir(), 'taskoid-bench-'));
const server = await startSeededServer('taskoid_cli_bench', { AUTH_RATE_LIMIT: 'off' });
try {
  const bundle = await buildCliBundle(join(work, 'taskoid.cjs'));
  const sea = await buildCliBinary(join(work, 'taskoid-sea'), bundle);
  const variants: { name: string; command: string; args: string[] }[] = [
    { name: '(a) tsx launcher', command: process.execPath, args: ['--import', 'tsx', join(rootDir, 'packages/cli/src/main.ts')] },
    { name: '(b) esbuild bundle + node', command: process.execPath, args: [bundle] },
    { name: '(c) Node SEA of the bundle', command: sea, args: [] },
  ];
  const bun = spawnSync('bun', ['--version'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
  if (bun.status === 0) {
    const bunBinary = join(work, 'taskoid-bun');
    spawnChecked('bun', ['build', '--compile', '--minify', join(rootDir, 'packages/cli/src/main.ts'), '--outfile', bunBinary], { timeoutMs: 120_000 });
    variants.push({ name: `(d) bun build --compile (bun ${bun.stdout.trim()})`, command: bunBinary, args: [] });
  } else {
    console.log('bench: bun not on PATH, (d) skipped');
  }
  const home = join(work, 'home');
  const env = { HOME: home, TASKOID_ORIGIN: server.baseUrl, TASKOID_WORKSPACE: 'acme' };
  spawnChecked(process.execPath, [bundle, '--json', 'login', '--email', 'demo@taskoid.test', '--password', 'demo-taskoid-1234'], { env });
  const show = (timing: Timing): string => `${String(timing.medianMs).padStart(5)} ms  [${timing.samplesMs.join(', ')}]`;
  console.log(`bench: median of ${String(RUNS)} cold starts, node ${process.version}, ${process.platform}-${process.arch}`);
  for (const variant of variants) {
    timeCommand(variant.command, [...variant.args, '--version'], 1, env);
    const version = timeCommand(variant.command, [...variant.args, '--version'], RUNS, env);
    const list = timeCommand(variant.command, [...variant.args, '--json', 'task', 'list'], RUNS, env);
    console.log(`${variant.name}\n  --version            ${show(version)}\n  --json task list     ${show(list)}`);
  }
} finally {
  await server.stop();
  rmSync(work, { recursive: true, force: true });
}
