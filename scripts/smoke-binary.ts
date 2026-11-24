import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { z } from 'zod';

import { tasksListOutputSchema } from '@taskoid/contract';

import { BINARY_RUN_TIMEOUT_MS, buildCliBinary, timeCommand } from './cli-binary.js';
import { assert, rootDir, run, type SmokeTarget } from './smoke-cli.js';

const NFR6_BUDGET_MS = { version: 300, taskList: 700 } as const;
// Shared CI runners are slower and noisier than the ADR-0017 workstation numbers.
const CI_FACTOR = 3;
const RUNS = 5;

const versionSchema = z.object({ version: z.string() });
const okEnvelope = <T extends z.ZodType>(data: T) => z.object({ ok: z.literal(true), data });

export const assertCliBinary = async (target: SmokeTarget, homes: string[]): Promise<void> => {
  const home = mkdtempSync(join(tmpdir(), 'smoke-binary-'));
  homes.push(home);
  const binary = await buildCliBinary(join(home, 'taskoid'));
  const env = { HOME: home, TASKOID_ORIGIN: target.baseUrl, TASKOID_WORKSPACE: target.tenant };
  const exec = (args: string[]) => run(binary, args, env, home, BINARY_RUN_TIMEOUT_MS);

  const pkg = versionSchema.parse(JSON.parse(readFileSync(join(rootDir, 'packages/cli/package.json'), 'utf8')));
  const version = await exec(['--version']);
  assert(version.code === 0 && version.stdout.trim() === pkg.version, `binary --version: expected ${pkg.version}, got ${version.code} ${version.stdout}${version.stderr}`);
  const health = await exec(['--json', 'health']);
  assert(health.code === 0 && okEnvelope(z.object({ status: z.literal('ok') }).loose()).safeParse(JSON.parse(health.stdout)).success, `binary health --json failed: ${health.stdout}${health.stderr}`);
  const login = await exec(['--json', 'login', '--email', target.email, '--password', target.password]);
  assert(login.code === 0, `binary login failed: ${login.stdout}${login.stderr}`);
  const list = await exec(['--json', 'task', 'list']);
  assert(list.code === 0 && okEnvelope(tasksListOutputSchema).safeParse(JSON.parse(list.stdout)).success, `binary task list --json failed: ${list.stdout}${list.stderr}`);

  const versionTiming = timeCommand(binary, ['--version'], RUNS, env);
  const listTiming = timeCommand(binary, ['--json', 'task', 'list'], RUNS, env);
  console.log(`smoke: binary cold start median of ${String(RUNS)}: --version ${String(versionTiming.medianMs)} ms, task list --json ${String(listTiming.medianMs)} ms (NFR-6 ${String(NFR6_BUDGET_MS.version)}/${String(NFR6_BUDGET_MS.taskList)} ms, asserted at x${String(CI_FACTOR)})`);
  assert(versionTiming.medianMs <= NFR6_BUDGET_MS.version * CI_FACTOR, `binary --version median ${String(versionTiming.medianMs)} ms exceeds ${String(NFR6_BUDGET_MS.version * CI_FACTOR)} ms [${versionTiming.samplesMs.join(', ')}]`);
  assert(listTiming.medianMs <= NFR6_BUDGET_MS.taskList * CI_FACTOR, `binary task list median ${String(listTiming.medianMs)} ms exceeds ${String(NFR6_BUDGET_MS.taskList * CI_FACTOR)} ms [${listTiming.samplesMs.join(', ')}]`);
};
