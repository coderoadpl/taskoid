import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCliBinary, buildCliBundle, timeCommand, type Timing } from './cli-binary.js';
import { startSeededServer } from './seeded-stack.js';
import { assert, rootDir } from './smoke-cli.js';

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
  const bun = spawnSync('bun', ['--version'], { encoding: 'utf8' });
  if (bun.status === 0) {
    const bunBinary = join(work, 'taskoid-bun');
    const compiled = spawnSync('bun', ['build', '--compile', '--minify', join(rootDir, 'packages/cli/src/main.ts'), '--outfile', bunBinary], { encoding: 'utf8' });
    assert(compiled.status === 0, `bun build --compile failed:\n${compiled.stdout}${compiled.stderr}`);
    variants.push({ name: `(d) bun build --compile (bun ${bun.stdout.trim()})`, command: bunBinary, args: [] });
  } else {
    console.log('bench: bun not on PATH, (d) skipped');
  }
  const home = join(work, 'home');
  const env = { HOME: home, TASKOID_ORIGIN: server.baseUrl, TASKOID_WORKSPACE: 'acme' };
  const login = spawnSync(process.execPath, [bundle, '--json', 'login', '--email', 'demo@taskoid.test', '--password', 'demo-taskoid-1234'], { encoding: 'utf8', env: { ...process.env, ...env } });
  assert(login.status === 0, `login failed:\n${login.stdout}${login.stderr}`);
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
