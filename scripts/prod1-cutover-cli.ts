import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import { type Check, failed, formatChecks } from './prod1-checks.js';
import { type BackupInspection, type CommandResult, type PreflightDeps, runPreflight } from './prod1-preflight.js';
import { isServingStage, SERVING_STAGES } from './prod1-manifests.js';
import { OWN_ACCOUNTS_ROLLBACK_STEPS, ROLLBACK_STEPS, type RollbackDeps, runRollbackDrill } from './prod1-rollback-drill.js';
import { liveAuthRouteProbe, livePasswordProbe, runVerify, type VerifyDeps } from './prod1-verify.js';

export interface CliDeps extends PreflightDeps, RollbackDeps, VerifyDeps {
  readonly readText: (path: string) => string | undefined;
}

export interface CliResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export const EXAMPLE_PARAMS = 'ops/k8s/overlays/prod-1/params.example.env';
export const DEFAULT_MAX_BACKUP_AGE_MINUTES = 90;

export const USAGE = [
  'Usage: pnpm run k8s:preflight-cutover -- --params <file> --backup <file.dump.gpg> [--max-backup-age-minutes <n>] [--context <kube context>] [--json]',
  '       pnpm run k8s:verify-cutover -- --base-url https://<host> [--expect-sha <commit>] [--json]',
  '       pnpm run k8s:rollback-drill -- [--probe https://<host>] [--expect-tailnet <promoted app directory>] [--json]',
  'Each command takes --auth-stage cutover (the default) or own-accounts; own-accounts needs no --backup for an empty start and has no tailnet listener.',
  'Every check reads; none of them changes the cluster.',
].join('\n');

const OPTIONS = {
  preflight: {
    params: { type: 'string' },
    backup: { type: 'string' },
    'max-backup-age-minutes': { type: 'string' },
    context: { type: 'string' },
    'auth-stage': { type: 'string' },
    json: { type: 'boolean' },
  },
  verify: {
    'base-url': { type: 'string' },
    'expect-sha': { type: 'string' },
    'auth-stage': { type: 'string' },
    json: { type: 'boolean' },
  },
  'rollback-drill': {
    probe: { type: 'string' },
    'expect-tailnet': { type: 'string' },
    'auth-stage': { type: 'string' },
    json: { type: 'boolean' },
  },
} as const satisfies Record<string, ParseArgsOptionsConfig>;

type Command = keyof typeof OPTIONS;
const isCommand = (value: string | undefined): value is Command => value !== undefined && value in OPTIONS;

const usage = (message: string): CliResult => ({ code: 2, stdout: '', stderr: `${message}\n${USAGE}\n` });

const stageOf = (value: string | undefined) => {
  const stage = value ?? 'cutover';
  return isServingStage(stage) ? stage : undefined;
};

const stageUsage = (command: Command): CliResult => usage(`${command}: --auth-stage must be ${SERVING_STAGES.join(' or ')}`);

const report = (command: Command, checks: readonly Check[], json: boolean, epilogue: string): CliResult => {
  const passed = !failed(checks);
  const stdout = json
    ? `${JSON.stringify({ command, ok: passed, checks }, null, 2)}\n`
    : `${formatChecks(command, checks)}\n${epilogue === '' ? '' : `\n${epilogue}\n`}`;
  return { code: passed ? 0 : 1, stdout, stderr: '' };
};

const preflight = async (args: readonly string[], deps: CliDeps): Promise<CliResult> => {
  const { values } = parseArgs({ args: [...args], options: OPTIONS.preflight, strict: true, allowPositionals: false });
  const authStage = stageOf(values['auth-stage']);
  if (authStage === undefined) return stageUsage('preflight');
  if (values.params === undefined) return usage('preflight: --params is required');
  const maxAge = values['max-backup-age-minutes'] ?? String(DEFAULT_MAX_BACKUP_AGE_MINUTES);
  if (!/^[1-9][0-9]{0,4}$/.test(maxAge)) return usage('preflight: --max-backup-age-minutes must be a whole number of minutes');
  const params = deps.readText(values.params);
  if (params === undefined) return usage(`preflight: cannot read ${values.params}`);
  const exampleParams = deps.readText(EXAMPLE_PARAMS);
  if (exampleParams === undefined) return usage(`preflight: cannot read ${EXAMPLE_PARAMS}`);
  const checks = await runPreflight({
    params,
    exampleParams,
    backupPath: values.backup,
    maxBackupAgeMinutes: Number(maxAge),
    context: values.context,
    authStage,
  }, deps);
  return report('preflight', checks, values.json === true, '');
};

const verify = async (args: readonly string[], deps: CliDeps): Promise<CliResult> => {
  const { values } = parseArgs({ args: [...args], options: OPTIONS.verify, strict: true, allowPositionals: false });
  const authStage = stageOf(values['auth-stage']);
  if (authStage === undefined) return stageUsage('verify');
  if (values['base-url'] === undefined) return usage('verify: --base-url is required');
  const checks = await runVerify({ baseUrl: values['base-url'], expectSha: values['expect-sha'], authStage }, deps);
  return report('verify', checks, values.json === true, '');
};

const rollbackDrill = async (args: readonly string[], deps: CliDeps): Promise<CliResult> => {
  const { values } = parseArgs({ args: [...args], options: OPTIONS['rollback-drill'], strict: true, allowPositionals: false });
  const authStage = stageOf(values['auth-stage']);
  if (authStage === undefined) return stageUsage('rollback-drill');
  if (authStage === 'own-accounts' && values['expect-tailnet'] !== undefined) {
    return usage('rollback-drill: --expect-tailnet is for --auth-stage cutover only; own-accounts has no tailnet listener');
  }
  const checks = await runRollbackDrill({
    probeUrl: values.probe,
    authStage,
    ...(values['expect-tailnet'] === undefined ? {} : { expectTailnet: values['expect-tailnet'] }),
  }, deps);
  return report('rollback-drill', checks, values.json === true, authStage === 'cutover' ? ROLLBACK_STEPS : OWN_ACCOUNTS_ROLLBACK_STEPS);
};

const RUNNERS = { preflight, verify, 'rollback-drill': rollbackDrill } as const satisfies Record<Command, (args: readonly string[], deps: CliDeps) => Promise<CliResult>>;

export const runCli = async (argv: readonly string[], deps: CliDeps): Promise<CliResult> => {
  const [command, ...rest] = argv.filter((arg) => arg !== '--');
  if (!isCommand(command)) return usage(`unknown command ${command ?? '(none)'}`);
  try {
    return await RUNNERS[command](rest, deps);
  } catch (error) {
    if (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS')) return usage(`${command}: ${error.message}`);
    throw error;
  }
};

export const inspectBackupFile = async (path: string): Promise<BackupInspection> => {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return { kind: 'missing', message: `cannot read the backup artifact ${path}` };
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  let sidecar: string | undefined;
  try {
    sidecar = readFileSync(`${path}.sha256`, 'utf8');
  } catch {
    sidecar = undefined;
  }
  return { kind: 'found', name: basename(path), size, sha256: hash.digest('hex'), sidecar };
};

export const SECRET_KEY_NAMES_TEMPLATE = 'go-template={{range $key, $value := .data}}{{$key}}{{"\\n"}}{{end}}';

export const liveCliDeps = (options: { readonly repoRoot: string; readonly cwd: string; readonly env: NodeJS.ProcessEnv }): CliDeps => {
  const run = (command: string, args: readonly string[]): CommandResult => {
    const result = spawnSync(command, args, { encoding: 'utf8', env: options.env, maxBuffer: 32 * 1024 * 1024 });
    return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.error?.message ?? result.stderr ?? '' };
  };
  return {
    fetch: (input, init) => fetch(input, init),
    probePassword: livePasswordProbe,
    probeAuthRoute: liveAuthRouteProbe,
    readText: (path) => {
      try {
        return readFileSync(path === EXAMPLE_PARAMS ? join(options.repoRoot, path) : resolve(options.cwd, path), 'utf8');
      } catch {
        return undefined;
      }
    },
    render: (overlay) => run('kubectl', ['kustomize', '--load-restrictor', 'LoadRestrictionsNone', join(options.repoRoot, 'ops/k8s/overlays/prod-1', overlay)]),
    listContract: (stage) => run('sh', [join(options.repoRoot, 'ops/k8s/scripts/create-secrets.sh'), '--list', ...(stage === 'own-accounts' ? ['--own-accounts'] : [])]),
    secretKeys: (context, namespace, name) =>
      run('kubectl', ['--context', context, '--namespace', namespace, 'get', 'secret', name, '--output', SECRET_KEY_NAMES_TEMPLATE]),
    inspectBackup: (path) => inspectBackupFile(resolve(options.cwd, path)),
    now: () => new Date(),
  };
};
