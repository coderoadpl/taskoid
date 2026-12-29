import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { type Fetch } from './prod1-checks.js';
import { type CliDeps, EXAMPLE_PARAMS, inspectBackupFile, liveCliDeps, runCli, SECRET_KEY_NAMES_TEMPLATE, USAGE } from './prod1-cutover-cli.js';
import { REQUIRED_SECRET_KEYS } from './prod1-preflight.js';
import { ROLLBACK_STEPS } from './prod1-rollback-drill.js';

const repoRoot = join(import.meta.dirname, '..');

type Stage = 'baseline' | 'cutover';

const OWNER_CONFIG = {
  TASKOID_AUTH_MODE: 'better-auth',
  SIGN_IN_POLICY: 'together-only',
  SECURE_COOKIES: 'true',
  TENANT_CREATION: 'closed',
  APP_BASE_URL: 'https://<TASKOID_HOST>',
  TOGETHER_OIDC_ISSUER: '<TOGETHER_ISSUER_URL>',
  TOGETHER_OIDC_CLIENT_ID: '<TOGETHER_CLIENT_ID>',
  TOGETHER_OIDC_OWNER_SUBJECT: '<OWNER_SUBJECT>',
  TOGETHER_OIDC_OWNER_USER_ID: '<OWNER_USER_ID>',
  TOGETHER_OIDC_OWNER_WORKSPACE_ID: '<OWNER_WORKSPACE_ID>',
};

const pod = (annotations: Record<string, string>, container: Record<string, unknown>): Record<string, unknown> => ({
  metadata: { annotations },
  spec: {
    automountServiceAccountToken: false,
    securityContext: { runAsNonRoot: true },
    containers: [{
      name: 'app',
      securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
      command: container['command'] ?? [],
      envFrom: [{ configMapRef: { name: container['config'] ?? 'taskoid-web-config' } }, { secretRef: { name: container['secret'] } }],
      env: container['env'] ?? [],
    }],
  },
});

const webConfig = (stage: Stage): Record<string, unknown> => ({
  apiVersion: 'v1',
  kind: 'ConfigMap',
  metadata: { name: 'taskoid-web-config', annotations: { 'taskoid/auth-stage': stage } },
  data: stage === 'cutover' ? { ...OWNER_CONFIG, OAUTH_SERVER: 'on' } : OWNER_CONFIG,
});

const appRender = (stage: Stage): unknown[] => [
  webConfig(stage),
  {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: 'taskoid-web', annotations: { 'taskoid/auth-stage': stage } },
    spec: { replicas: stage === 'cutover' ? 1 : 0, template: pod({ 'taskoid/auth-stage': stage }, { secret: 'taskoid-app-env' }) },
  },
];

const migrateRender = (linksOwner: boolean): unknown[] => [
  { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'taskoid-migrate-config' }, data: OWNER_CONFIG },
  {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: { name: 'taskoid-migrate' },
    spec: {
      template: pod({}, {
        config: 'taskoid-migrate-config',
        secret: 'taskoid-migrate-env',
        command: linksOwner
          ? ['sh', '-c', 'node server/adapters/db/migrate.js && node server/adapters/db/link-owner.js']
          : ['node', 'server/adapters/db/migrate.js'],
        env: [{ name: 'TOGETHER_OIDC_CLIENT_SECRET', valueFrom: { secretKeyRef: { name: 'taskoid-app-env', key: 'TOGETHER_OIDC_CLIENT_SECRET' } } }],
      }),
    },
  },
];

const toYaml = (objects: readonly unknown[]): string => objects.map((object) => JSON.stringify(object)).join('\n---\n');

const KUBECTL_STUB = [
  '#!/bin/sh',
  'printf \'%s\\n\' "$*" >>"$STUB_LOG"',
  'last=""; for arg in "$@"; do last="$arg"; done',
  'case "$1" in',
  '  kustomize) cat "$STUB_RENDERS/$(basename "$last").yaml" ;;',
  '  --context) cat "$STUB_RENDERS/$2-$4-$7.keys" ;;',
  '  *) echo "unexpected kubectl $*" >&2; exit 64 ;;',
  'esac',
  '',
].join('\n');

interface Sandbox {
  readonly root: string;
  readonly cwd: string;
  readonly log: string;
  readonly deps: CliDeps;
}

let box: Sandbox;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'prod1-cutover-cli-'));
  const bin = join(root, 'bin');
  const renders = join(root, 'renders');
  const cwd = join(root, 'operator');
  for (const dir of [bin, renders, cwd]) mkdirSync(dir);
  writeFileSync(join(bin, 'kubectl'), KUBECTL_STUB);
  chmodSync(join(bin, 'kubectl'), 0o755);
  writeFileSync(join(renders, 'app.yaml'), toYaml(appRender('baseline')));
  writeFileSync(join(renders, 'app-cutover.yaml'), toYaml(appRender('cutover')));
  writeFileSync(join(renders, 'migrate-cutover.yaml'), toYaml(migrateRender(true)));
  writeFileSync(join(renders, 'migrate.yaml'), toYaml(migrateRender(false)));
  for (const [secret, keys] of Object.entries(REQUIRED_SECRET_KEYS)) {
    const [namespace = '', name = ''] = secret.split('/');
    writeFileSync(join(renders, `prod-1-${namespace}-${name}.keys`), keys.map((key) => `${key}\n`).join(''));
  }
  const log = join(root, 'kubectl.log');
  writeFileSync(log, '');
  const env = { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, STUB_LOG: log, STUB_RENDERS: renders };
  box = { root, cwd, log, deps: liveCliDeps({ repoRoot, cwd, env }) };
});

afterEach(() => {
  rmSync(box.root, { recursive: true, force: true });
});

const kubectlCalls = (): string[] => readFileSync(box.log, 'utf8').split('\n').filter((line) => line !== '');

const reportSchema = z.object({
  command: z.string(),
  ok: z.boolean(),
  checks: z.array(z.object({ name: z.string(), status: z.enum(['ok', 'fail', 'skip']), detail: z.string() })),
});

const backupStamp = (date: Date): string => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

const writeBackup = (dir: string, name: string, content: string, sidecar: boolean): string => {
  const path = join(dir, name);
  writeFileSync(path, content);
  if (sidecar) writeFileSync(`${path}.sha256`, `${createHash('sha256').update(content).digest('hex')}  ${name}\n`);
  return path;
};

const OWNER_PARAMS = [
  'TASKOID_HOST=taskoid.owner.test',
  'TOGETHER_ISSUER_URL=http://issuer.together.test',
  'TOGETHER_CLIENT_ID=taskoid-prod-1',
  'OWNER_SUBJECT=together:owner-42',
  'OWNER_USER_ID=usr_owner42',
  'OWNER_WORKSPACE_ID=wsp_01kc000000e008000000000099',
  'KUBE_API_ADDRESS=192.0.2.11',
  'POD_CIDR=10.42.0.0/16',
  'CLUSTER_ISSUER=letsencrypt-owner',
  'DATABASE_HOST=managed-database',
  'DATABASE_ENDPOINT=managed-database.owner.test',
  'DATABASE_ADDRESS=192.0.2.21',
  'DATABASE_PORT=5432',
  'DATABASE_CA_BASE64=LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUJoekNDQVMyZ0F3SUJBZ0lVRy9lZm9hdG0yekR1T2JDN280V3ZhdzZ6U1FVd0NnWUlLb1pJemowRUF3SXcKR1RFWE1CVUdBMVVFQXd3T2IzUm9aWEl0WkdGMFlXSmhjMlV3SGhjTk1qWXhNakkyTVRnMU1qUTBXaGNOTXpZeApNakl6TVRnMU1qUTBXakFaTVJjd0ZRWURWUVFEREE1dmRHaGxjaTFrWVhSaFltRnpaVEJaTUJNR0J5cUdTTTQ5CkFnRUdDQ3FHU000OUF3RUhBMElBQkF0a1dGVGZJMEtiNnlwREdweDcvS1lhVTBMaUZLdEhvRXpYNDZZbXgvNzYKMDZtai8rTWZBcEV2aldnajFIUTRqNWptRC9NcUVLa0FFRkVraUdCTEI0aWpVekJSTUIwR0ExVWREZ1FXQkJUQQpXQ0xTaWtIaHBJaWxCaFlxQitrYW05V0dnVEFmQmdOVkhTTUVHREFXZ0JUQVdDTFNpa0hocElpbEJoWXFCK2thCm05V0dnVEFQQmdOVkhSTUJBZjhFQlRBREFRSC9NQW9HQ0NxR1NNNDlCQU1DQTBnQU1FVUNJUUQ2a2xVUWFPZncKK3dvWWdKTTR0ZHZGY0orSlNjY1JJNEw5UVBxNEhEWC9YZ0lnVkRraXdNa1ZlLzVHbGhiOGQwNG1oekN4WVk0VQpCeEloR2VrOFRlMDZmNHc9Ci0tLS0tRU5EIENFUlRJRklDQVRFLS0tLS0K',
  'DATABASE_APP_ROLE=app__rw',
  'DATABASE_BACKUP_ROLE=backup__ro',
].join('\n');

const MUTATING_VERBS = /\b(apply|create|delete|edit|patch|replace|scale|annotate|label|rollout|exec|cp|drain|cordon|suspend|resume)\b/;

describe('prod1 cutover CLI', () => {
  it('answers usage errors with exit 2 and the usage text', async () => {
    for (const [argv, message] of [
      [[], 'unknown command (none)'],
      [['apply'], 'unknown command apply'],
      [['verify'], 'verify: --base-url is required'],
      [['verify', '--base-url', 'https://t.test', '--force'], "verify: Unknown option '--force'"],
      [['preflight'], 'preflight: --params is required'],
      [['preflight', '--params', 'params.env', '--max-backup-age-minutes', '0'], 'preflight: --max-backup-age-minutes must be a whole number of minutes'],
      [['preflight', '--params', 'missing.env'], 'preflight: cannot read missing.env'],
      [['preflight', '--auth-stage', 'baseline'], 'preflight: --auth-stage must be cutover or own-accounts'],
      [['verify', '--auth-stage', 'baseline'], 'verify: --auth-stage must be cutover or own-accounts'],
      [['rollback-drill', '--auth-stage', 'baseline'], 'rollback-drill: --auth-stage must be cutover or own-accounts'],
    ] as const) {
      const result = await runCli(argv, box.deps);
      expect(result.code, argv.join(' ')).toBe(2);
      expect(result.stdout, argv.join(' ')).toBe('');
      expect(result.stderr, argv.join(' ')).toContain(message);
      expect(result.stderr, argv.join(' ')).toContain(USAGE);
    }
    expect(kubectlCalls()).toEqual([]);
  });

  it('reports a missing example parameter file as a usage error', async () => {
    const deps: CliDeps = { ...box.deps, readText: (path) => (path === EXAMPLE_PARAMS ? undefined : OWNER_PARAMS) };
    const result = await runCli(['preflight', '--params', 'params.env'], deps);
    expect([result.code, result.stderr.split('\n')[0]]).toEqual([2, `preflight: cannot read ${EXAMPLE_PARAMS}`]);
  });

  it('runs preflight through kubectl kustomize and key-name reads only', async () => {
    writeFileSync(join(box.cwd, 'params.env'), OWNER_PARAMS);
    const name = `taskoid-${backupStamp(new Date(Date.now() - 10 * 60_000))}-a1b2c3.dump.gpg`;
    writeBackup(box.cwd, name, 'encrypted dump', true);
    const result = await runCli(['--', 'preflight', '--params', 'params.env', '--backup', name, '--context', 'prod-1', '--json'], box.deps);
    const report = reportSchema.parse(JSON.parse(result.stdout));
    expect(result.code).toBe(1);
    expect(report.command).toBe('preflight');
    expect(report.ok).toBe(false);
    expect(report.checks.filter((check) => check.status === 'fail').map((check) => check.name)).toEqual(['params.TOGETHER_ISSUER_URL']);
    expect(report.checks.find((check) => check.name === 'secrets.cluster')?.status).toBe('ok');
    expect(report.checks.find((check) => check.name === 'backup.fresh')?.status).toBe('ok');
    const overlays = join(repoRoot, 'ops/k8s/overlays/prod-1');
    expect(kubectlCalls()).toEqual([
      `kustomize --load-restrictor LoadRestrictionsNone ${overlays}/app-cutover`,
      `kustomize --load-restrictor LoadRestrictionsNone ${overlays}/migrate-cutover`,
      `kustomize --load-restrictor LoadRestrictionsNone ${overlays}/migrate`,
      ...Object.keys(REQUIRED_SECRET_KEYS).map((secret) => {
        const [namespace, secretName] = secret.split('/');
        return `--context prod-1 --namespace ${namespace ?? ''} get secret ${secretName ?? ''} --output ${SECRET_KEY_NAMES_TEMPLATE}`;
      }),
    ]);
    expect(kubectlCalls().filter((call) => MUTATING_VERBS.test(call.replace(SECRET_KEY_NAMES_TEMPLATE, '')))).toEqual([]);
  });

  it('fails preflight with exit 1 on a duplicate OWNER_SUBJECT without calling kubectl', async () => {
    writeFileSync(join(box.cwd, 'params.env'), OWNER_PARAMS.replace('OWNER_SUBJECT=together:owner-42', 'OWNER_SUBJECT=example-owner-subject\nOWNER_SUBJECT=together:owner-42'));
    const result = await runCli(['preflight', '--params', 'params.env', '--json'], box.deps);
    const report = reportSchema.parse(JSON.parse(result.stdout));
    expect(result.code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.checks).toEqual([{ name: 'params.file', status: 'fail', detail: 'OWNER_SUBJECT is set more than once (again on line 5); keep exactly one value' }]);
    expect(kubectlCalls()).toEqual([]);
  });

  it('runs the rollback drill from both renders and prints the rollback steps', async () => {
    const text = await runCli(['rollback-drill'], box.deps);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain('rollback-drill: PASS (5 checks)');
    expect(text.stdout).toContain(ROLLBACK_STEPS);
    const json = await runCli(['rollback-drill', '--json'], box.deps);
    expect(reportSchema.parse(JSON.parse(json.stdout)).checks.every((check) => check.status === 'ok')).toBe(true);
    expect(kubectlCalls().map((call) => call.split(' ').at(-1)?.split('/').at(-1))).toEqual(['app', 'app-cutover', 'app', 'app-cutover']);
    expect(kubectlCalls().every((call) => call.startsWith('kustomize '))).toBe(true);
  });

  it('checks the promoted app directory relative to the operator and fails without its tailnet manifest', async () => {
    const app = join(box.cwd, 'clusters/prod-1/taskoid/app');
    mkdirSync(app, { recursive: true });
    const args = ['rollback-drill', '--expect-tailnet', 'clusters/prod-1/taskoid/app', '--json'];
    const missing = await runCli(args, box.deps);
    expect(missing.code).toBe(1);
    expect(reportSchema.parse(JSON.parse(missing.stdout)).checks.filter((check) => check.status === 'fail')).toEqual([
      { name: 'drill.tailnet', status: 'fail', detail: expect.stringContaining('tailnet.yaml is missing') },
    ]);
    writeFileSync(join(app, 'tailnet.yaml'), 'kind: Deployment\n');
    const present = await runCli(args, box.deps);
    expect(present.code).toBe(0);
    expect(reportSchema.parse(JSON.parse(present.stdout)).checks).toHaveLength(6);
    expect(kubectlCalls().every((call) => call.startsWith('kustomize '))).toBe(true);
  });

  it('fails verify with exit 1 when the target does not answer', async () => {
    const offline: Fetch = async () => Promise.reject(new Error('connect ECONNREFUSED'));
    const result = await runCli(['verify', '--base-url', 'https://taskoid.owner.test'], {
      ...box.deps,
      fetch: offline,
      probePassword: async () => Promise.resolve({ kind: 'error', message: 'connect ECONNREFUSED' }),
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('verify: FAIL (12 of 13 checks failed)');
  });

  it('hands the own-accounts stage to verify, preflight and the drill', async () => {
    const unreachable = { kind: 'error', message: 'connect ECONNREFUSED' } as const;
    const verified = await runCli(['verify', '--base-url', 'https://taskoid.owner.test', '--auth-stage', 'own-accounts'], {
      ...box.deps,
      fetch: async () => Promise.reject(new Error('connect ECONNREFUSED')),
      probeAuthRoute: async () => Promise.resolve(unreachable),
    });
    expect(verified.stdout).toContain('auth.rate-limit');
    writeFileSync(join(box.cwd, 'params.env'), OWNER_PARAMS);
    await runCli(['preflight', '--params', 'params.env', '--auth-stage', 'own-accounts'], box.deps);
    await runCli(['rollback-drill', '--auth-stage', 'own-accounts'], box.deps);
    expect(kubectlCalls().map((call) => call.split('/').at(-1))).toEqual([
      'app-own-accounts', 'migrate-own-accounts', 'app-own-accounts-stopped', 'app-own-accounts',
    ]);
    const contradictory = await runCli(['rollback-drill', '--auth-stage', 'own-accounts', '--expect-tailnet', 'clusters/prod-1/taskoid/app'], box.deps);
    expect(contradictory.code).toBe(2);
    expect(contradictory.stderr).toContain('own-accounts has no tailnet listener');
  });

  it('hashes a backup artifact and reads its sidecar', async () => {
    const withSidecar = writeBackup(box.cwd, 'taskoid-20261219T100700Z-a1b2c3.dump.gpg', 'payload', true);
    expect(await inspectBackupFile(withSidecar)).toEqual({
      kind: 'found',
      name: 'taskoid-20261219T100700Z-a1b2c3.dump.gpg',
      size: 7,
      sha256: createHash('sha256').update('payload').digest('hex'),
      sidecar: `${createHash('sha256').update('payload').digest('hex')}  taskoid-20261219T100700Z-a1b2c3.dump.gpg\n`,
    });
    const bare = writeBackup(box.cwd, 'taskoid-20261219T110700Z-d4e5f6.dump.gpg', '', false);
    expect(await inspectBackupFile(bare)).toMatchObject({ kind: 'found', size: 0, sidecar: undefined });
    expect(await inspectBackupFile(join(box.cwd, 'absent.dump.gpg'))).toEqual({ kind: 'missing', message: `cannot read the backup artifact ${join(box.cwd, 'absent.dump.gpg')}` });
  });

  it('reads the example parameters from the repository and other paths from the operator directory', () => {
    writeFileSync(join(box.cwd, 'params.env'), OWNER_PARAMS);
    expect(box.deps.readText('params.env')).toBe(OWNER_PARAMS);
    expect(box.deps.readText(EXAMPLE_PARAMS)).toBe(readFileSync(join(repoRoot, EXAMPLE_PARAMS), 'utf8'));
    expect(box.deps.readText('absent.env')).toBeUndefined();
    expect(box.deps.listContract('cutover').stdout).toContain('taskoid/taskoid-app-env TOGETHER_OIDC_CLIENT_SECRET');
    expect(box.deps.listContract('own-accounts').stdout).toContain('taskoid/taskoid-app-env TOKEN_PEPPERS');
    expect(box.deps.listContract('own-accounts').stdout).not.toContain('TOGETHER');
  });
});
