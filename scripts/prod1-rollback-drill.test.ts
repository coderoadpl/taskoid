import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';

import { API_PATHS } from '@taskoid/contract';
import { afterEach, describe, expect, it } from 'vitest';

import { type Check, type Fetch } from './prod1-checks.js';
import { parseManifests, type Manifest } from './prod1-manifests.js';
import { type CommandResult } from './prod1-preflight.js';
import { OWN_ACCOUNTS_ROLLBACK_STEPS, ROLLBACK_STEPS, type RollbackDeps, runRollbackDrill, stageDifferences, stageProblems } from './prod1-rollback-drill.js';
import { AUTHORIZATION_SERVER_METADATA } from './prod1-verify.js';

type Stage = 'baseline' | 'cutover';

const SHARED_CONFIG = { SIGN_IN_POLICY: 'together-only', TASKOID_AUTH_MODE: 'better-auth', APP_BASE_URL: 'https://<TASKOID_HOST>' };

const stageObjects = (stage: Stage, overrides: { replicas?: number; config?: Record<string, string>; image?: string } = {}): Record<string, unknown>[] => [
  {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'taskoid-web-config', namespace: 'taskoid', annotations: { 'taskoid/auth-stage': stage } },
    data: overrides.config ?? (stage === 'cutover' ? { ...SHARED_CONFIG, OAUTH_SERVER: 'on' } : SHARED_CONFIG),
  },
  {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: 'taskoid-web', namespace: 'taskoid', annotations: { 'taskoid/auth-stage': stage } },
    spec: {
      replicas: overrides.replicas ?? (stage === 'cutover' ? 1 : 0),
      template: {
        metadata: { annotations: { 'taskoid/auth-stage': stage, 'taskoid/config-revision': '<CONFIG_REVISION>' } },
        spec: { containers: [{ name: 'app', image: overrides.image ?? 'ghcr.io/coderoadpl/taskoid@sha256:<APP_DIGEST>' }] },
      },
    },
  },
  { apiVersion: 'v1', kind: 'Service', metadata: { name: 'taskoid-web', namespace: 'taskoid', annotations: { 'taskoid/auth-stage': stage } } },
];

const toYaml = (objects: readonly unknown[]): string => objects.map((object) => JSON.stringify(object)).join('\n---\n');

const manifests = (objects: readonly unknown[]): readonly Manifest[] => {
  const parsed = parseManifests(toYaml(objects));
  if (parsed.kind === 'error') throw new Error(parsed.message);
  return parsed.manifests;
};

const renderer = (stages: Partial<Record<Stage, readonly unknown[]>> = {}): RollbackDeps['render'] => (overlay): CommandResult => {
  const stage: Stage | undefined = overlay === 'app' ? 'baseline' : overlay === 'app-cutover' ? 'cutover' : undefined;
  if (stage === undefined) return { status: 1, stdout: '', stderr: `no overlay ${overlay}\n` };
  return { status: 0, stdout: toYaml(stages[stage] ?? stageObjects(stage)), stderr: '' };
};

const noFile = (): undefined => undefined;

const noNetwork: Fetch = async () => Promise.reject(new Error('no request may leave'));

const find = (checks: readonly Check[], name: string): Check => {
  const check = checks.find((entry) => entry.name === name);
  if (check === undefined) throw new Error(`no ${name} check`);
  return check;
};

describe('rollback-drill', () => {
  it('passes when the two stages differ only in the auth-stage fields', async () => {
    const checks = await runRollbackDrill({ probeUrl: undefined }, { render: renderer(), readText: noFile, fetch: noNetwork });
    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ['drill.render', 'ok'],
      ['drill.baseline', 'ok'],
      ['drill.cutover', 'ok'],
      ['drill.diff', 'ok'],
      ['drill.tailscale', 'ok'],
    ]);
    expect(find(checks, 'drill.render').detail).toBe('overlays/prod-1/app renders 3 objects, overlays/prod-1/app-cutover 3');
  });

  it.each([undefined, '', ' \n'])('fails when an expected promoted tailnet manifest is absent or empty (%s)', async (text) => {
    const paths: string[] = [];
    const checks = await runRollbackDrill({ probeUrl: undefined, expectTailnet: '/production/app' }, {
      render: renderer(), fetch: noNetwork,
      readText: (path) => { paths.push(path); return text; },
    });
    expect(paths).toEqual(['/production/app/tailnet.yaml']);
    expect(find(checks, 'drill.tailnet')).toMatchObject({ status: 'fail', detail: expect.stringContaining('promote with --with-tailnet') });
  });

  it('passes with a promoted tailnet manifest and leaves file checks opt-in', async () => {
    const paths: string[] = [];
    const deps: RollbackDeps = {
      render: renderer(), fetch: noNetwork,
      readText: (path) => { paths.push(path); return 'kind: Deployment\n'; },
    };
    const checks = await runRollbackDrill({ probeUrl: undefined, expectTailnet: '/production/app' }, deps);
    expect(find(checks, 'drill.tailnet').status).toBe('ok');
    expect(paths).toHaveLength(1);
    await runRollbackDrill({ probeUrl: undefined }, deps);
    expect(paths).toHaveLength(1);
  });

  it('flags a cutover that changes anything beyond the auth stage', () => {
    const baseline = manifests(stageObjects('baseline'));
    expect(stageDifferences(baseline, manifests(stageObjects('cutover', { image: 'ghcr.io/coderoadpl/taskoid:latest' })))).toEqual(['Deployment/taskoid-web differs beyond the auth stage']);
    expect(stageDifferences(baseline, manifests(stageObjects('cutover', { config: { ...SHARED_CONFIG, OAUTH_SERVER: 'on', SECURE_COOKIES: 'false' } })))).toEqual(['ConfigMap/taskoid-web-config differs beyond the auth stage']);
    expect(stageDifferences(baseline, manifests([...stageObjects('cutover'), { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'extra' } }]))).toEqual(['ConfigMap/extra exists only in the cutover']);
    expect(stageDifferences(baseline, manifests(stageObjects('cutover').slice(0, 2)))).toEqual(['Service/taskoid-web exists only in the baseline']);
  });

  it('requires a stopped baseline without the OAuth server and a running cutover with it', () => {
    expect(stageProblems(manifests(stageObjects('baseline', { replicas: 1, config: { ...SHARED_CONFIG, OAUTH_SERVER: 'on' } })), 'baseline')).toEqual([
      'baseline: taskoid-web runs 1 replicas, expected 0',
      'baseline: OAUTH_SERVER is on',
    ]);
    expect(stageProblems(manifests(stageObjects('cutover', { replicas: 0, config: { SIGN_IN_POLICY: 'open' } })), 'cutover')).toEqual([
      'cutover: taskoid-web runs no replica',
      'cutover: OAUTH_SERVER is off',
      'cutover: SIGN_IN_POLICY is open',
    ]);
    expect(stageProblems(manifests(stageObjects('baseline')), 'cutover')).toEqual([
      'cutover: the pod template is annotated baseline',
      'cutover: taskoid-web runs no replica',
      'cutover: OAUTH_SERVER is off',
    ]);
    expect(stageProblems(manifests(stageObjects('cutover').slice(2)), 'baseline')).toEqual(['baseline: taskoid-web or taskoid-web-config is missing']);
  });

  it('fails when a stage does not render, cannot be parsed or still names tailscale-single-owner', async () => {
    const missing = await runRollbackDrill({ probeUrl: undefined }, {
      render: (overlay) => (overlay === 'app' ? { status: 1, stdout: '', stderr: 'no kustomization\n' } : { status: 0, stdout: ': [', stderr: '' }),
      readText: noFile, fetch: noNetwork,
    });
    expect(missing).toHaveLength(1);
    expect(find(missing, 'drill.render').detail).toMatch(/^kubectl kustomize overlays\/prod-1\/app failed: no kustomization; overlays\/prod-1\/app-cutover: /);
    const tailscale = await runRollbackDrill({ probeUrl: undefined }, {
      render: renderer({ baseline: stageObjects('baseline', { config: { ...SHARED_CONFIG, TASKOID_AUTH_MODE: 'tailscale-single-owner' } }) }),
      readText: noFile, fetch: noNetwork,
    });
    expect(find(tailscale, 'drill.tailscale').status).toBe('fail');
  });

  describe('probe', () => {
    interface Reply {
      readonly status: number;
      readonly headers?: Record<string, string>;
      readonly body?: string;
    }

    const servers: Server[] = [];

    afterEach(async () => {
      await Promise.all(servers.splice(0).map(async (server) => new Promise((resolve) => server.close(resolve))));
    });

    const serve = async (reply: Reply): Promise<{ origin: string; requested: string[] }> => {
      const requested: string[] = [];
      const server = createServer((request, response) => {
        requested.push(request.url ?? '');
        response.writeHead(reply.status, reply.headers ?? {}).end(reply.body ?? '');
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('no port');
      return { origin: `http://127.0.0.1:${address.port}`, requested };
    };

    const probeChecks = async (probeUrl: string, fetchImpl: Fetch = fetch): Promise<Check[]> =>
      (await runRollbackDrill({ probeUrl }, { render: renderer(), readText: noFile, fetch: fetchImpl })).filter((check) => check.name.startsWith('drill.probe'));

    const TRAEFIK_503: Reply = { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'Service Unavailable' };

    it.each([
      ['503 Service Unavailable', TRAEFIK_503],
      ['502 Bad Gateway', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'Bad Gateway' }],
    ])('passes on the ingress no-backend %s', async (_label, reply) => {
      const { origin, requested } = await serve(reply);
      const checks = await probeChecks(origin);
      expect(requested).toEqual([API_PATHS.config, AUTHORIZATION_SERVER_METADATA]);
      expect(checks.map((check) => [check.name, check.status, check.detail])).toEqual([
        [`drill.probe ${API_PATHS.config}`, 'ok', `${origin}${API_PATHS.config} answers HTTP ${reply.status} from the ingress with no backend`],
        [`drill.probe ${AUTHORIZATION_SERVER_METADATA}`, 'ok', `${origin}${AUTHORIZATION_SERVER_METADATA} answers HTTP ${reply.status} from the ingress with no backend`],
      ]);
    });

    it.each([
      ['200 from the running app', { status: 200, headers: { 'content-type': 'application/json' }, body: '{}' }, 'HTTP 200, expected the ingress no-backend 503 or 502'],
      ['a 302 redirect', { status: 302, headers: { location: '/login' } }, 'HTTP 302, expected the ingress no-backend 503 or 502'],
      ['401', { status: 401 }, 'HTTP 401, expected the ingress no-backend 503 or 502'],
      ['403', { status: 403 }, 'HTTP 403, expected the ingress no-backend 503 or 502'],
      ['404', { status: 404, headers: { 'content-type': 'text/plain' }, body: '404 page not found' }, 'HTTP 404, expected the ingress no-backend 503 or 502'],
      ['500', { status: 500 }, 'HTTP 500, expected the ingress no-backend 503 or 502'],
      ['an app 503 carrying X-Request-Id', { status: 503, headers: { 'x-request-id': 'req-1' }, body: 'down' }, 'HTTP 503 carries X-Request-Id: the Taskoid app answered'],
      ['an app 503 problem document', { status: 503, headers: { 'content-type': 'application/problem+json' }, body: '{}' }, 'HTTP 503 is JSON: the Taskoid app answered'],
    ])('fails on %s', async (_label, reply, problem) => {
      const { origin } = await serve(reply);
      const checks = await probeChecks(origin);
      expect(checks.map((check) => [check.status, check.detail])).toEqual([
        ['fail', `${origin}${API_PATHS.config}: ${problem}`],
        ['fail', `${origin}${AUTHORIZATION_SERVER_METADATA}: ${problem}`],
      ]);
    });

    it('fails when nothing listens on the port', async () => {
      const { origin } = await serve(TRAEFIK_503);
      await Promise.all(servers.splice(0).map(async (server) => new Promise((resolve) => server.close(resolve))));
      const checks = await probeChecks(origin);
      expect(checks.map((check) => check.status)).toEqual(['fail', 'fail']);
      expect(checks[0]?.detail).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/config: unreachable \(.+\): nothing proves the ingress answers without a backend$/);
    });

    it.each([
      ['a DNS failure', Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND taskoid.owner.test'), { code: 'ENOTFOUND' }) }), 'fetch failed'],
      ['a TLS failure', new TypeError('fetch failed: unable to verify the first certificate'), 'fetch failed: unable to verify the first certificate'],
      ['a timeout', new DOMException('The operation was aborted due to timeout', 'TimeoutError'), 'The operation was aborted due to timeout'],
    ])('fails on %s', async (_label, error, message) => {
      const checks = await probeChecks('https://taskoid.owner.test', async () => Promise.reject(error));
      expect(checks.map((check) => [check.status, check.detail])).toEqual([
        ['fail', `https://taskoid.owner.test${API_PATHS.config}: unreachable (${message}): nothing proves the ingress answers without a backend`],
        ['fail', `https://taskoid.owner.test${AUTHORIZATION_SERVER_METADATA}: unreachable (${message}): nothing proves the ingress answers without a backend`],
      ]);
    });

    it('refuses a plain http probe off loopback', async () => {
      const checks = await probeChecks('http://taskoid.owner.test', noNetwork);
      expect(checks).toEqual([{ name: 'drill.probe', status: 'fail', detail: 'the base URL must use https (plain http only on loopback)' }]);
    });
  });

  it('prints the instant and durable rollback without running either', () => {
    const commands = ROLLBACK_STEPS.split('\n').map((line) => line.trim()).filter((line) => /^(flux|kubectl|<)/.test(line));
    const durable = '<taskoid checkout>/ops/k8s/scripts/rollback-cutover.sh --context <context> --digest sha256:<digest> --sha <commit> --params <params file>';
    expect(commands).toEqual([
      'flux --context <context> suspend kustomization taskoid-app -n taskoid-gitops &&',
      'kubectl --context <context> -n taskoid scale deployment taskoid-web --replicas=0',
      `${durable} --with-tailnet`,
      `${durable} --without-tailnet`,
    ]);
    const runbook = readFileSync(join(import.meta.dirname, '../ops/k8s/README.md'), 'utf8').split('\n');
    expect(commands.filter((command) => !runbook.includes(command))).toEqual([]);
  });
});

describe('rollback-drill --auth-stage own-accounts', () => {
  const ownAccounts = (replicas: number, config: Record<string, string> = {}): string => {
    const annotations = { 'taskoid/auth-stage': 'own-accounts' };
    return toYaml([
      { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'taskoid-web-config', annotations }, data: { SIGN_IN_POLICY: 'closed-registration', OAUTH_SERVER: 'on', ...config } },
      { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'taskoid-web', annotations }, spec: { replicas, template: { metadata: { annotations }, spec: { containers: [{ name: 'app' }] } } } },
    ]);
  };
  const drill = (serving: string, stopped: string): Promise<Check[]> => runRollbackDrill({ probeUrl: undefined, authStage: 'own-accounts' }, {
    render: (overlay) => ({ status: 0, stderr: '', stdout: overlay === 'app-own-accounts' ? serving : overlay === 'app-own-accounts-stopped' ? stopped : '' }),
    readText: noFile,
    fetch: noNetwork,
  });

  it('compares the stage with its own stopped state, not with the Together baseline', async () => {
    const checks = await drill(ownAccounts(1), ownAccounts(0));
    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ['drill.render', 'ok'], ['drill.own-accounts-stopped', 'ok'], ['drill.own-accounts', 'ok'], ['drill.diff', 'ok'], ['drill.tailscale', 'ok'],
    ]);
    expect(OWN_ACCOUNTS_ROLLBACK_STEPS).toContain('rollback-cutover.sh');
    expect(OWN_ACCOUNTS_ROLLBACK_STEPS).toMatch(/ --own-accounts$/);
    expect(OWN_ACCOUNTS_ROLLBACK_STEPS).not.toContain('tailnet');
  });

  it('fails when the stopped state still runs or either state opens registration', async () => {
    expect((await drill(ownAccounts(1), ownAccounts(1))).filter((check) => check.status === 'fail').map((check) => check.name)).toEqual(['drill.own-accounts-stopped']);
    const open = { SIGN_IN_POLICY: 'open' };
    expect((await drill(ownAccounts(1, open), ownAccounts(0, open))).filter((check) => check.status === 'fail').map((check) => check.name))
      .toEqual(['drill.own-accounts-stopped', 'drill.own-accounts']);
  });

  it('reports a failed check instead of ignoring expectTailnet for own-accounts', async () => {
    const paths: string[] = [];
    const checks = await runRollbackDrill({ probeUrl: undefined, authStage: 'own-accounts', expectTailnet: '/production/app' }, {
      render: (overlay) => ({ status: 0, stderr: '', stdout: overlay === 'app-own-accounts' ? ownAccounts(1) : overlay === 'app-own-accounts-stopped' ? ownAccounts(0) : '' }),
      readText: (path) => { paths.push(path); return undefined; },
      fetch: noNetwork,
    });
    expect(paths).toEqual([]);
    expect(checks.filter((check) => check.status === 'fail')).toEqual([
      { name: 'drill.tailnet', status: 'fail', detail: '--expect-tailnet is for --auth-stage cutover only; own-accounts has no tailnet listener' },
    ]);
  });
});
