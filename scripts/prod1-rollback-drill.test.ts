import { API_PATHS } from '@taskoid/contract';
import { describe, expect, it } from 'vitest';

import { type Check, type Fetch } from './prod1-checks.js';
import { parseManifests, type Manifest } from './prod1-manifests.js';
import { type CommandResult } from './prod1-preflight.js';
import { ROLLBACK_STEPS, type RollbackDeps, runRollbackDrill, stageDifferences, stageProblems } from './prod1-rollback-drill.js';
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

const noNetwork: Fetch = async () => Promise.reject(new Error('no request may leave'));

const find = (checks: readonly Check[], name: string): Check => {
  const check = checks.find((entry) => entry.name === name);
  if (check === undefined) throw new Error(`no ${name} check`);
  return check;
};

describe('rollback-drill', () => {
  it('passes when the two stages differ only in the auth-stage fields', async () => {
    const checks = await runRollbackDrill({ probeUrl: undefined }, { render: renderer(), fetch: noNetwork });
    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ['drill.render', 'ok'],
      ['drill.baseline', 'ok'],
      ['drill.cutover', 'ok'],
      ['drill.diff', 'ok'],
      ['drill.tailscale', 'ok'],
    ]);
    expect(find(checks, 'drill.render').detail).toBe('overlays/prod-1/app renders 3 objects, overlays/prod-1/app-cutover 3');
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
      fetch: noNetwork,
    });
    expect(missing).toHaveLength(1);
    expect(find(missing, 'drill.render').detail).toMatch(/^kubectl kustomize overlays\/prod-1\/app failed: no kustomization; overlays\/prod-1\/app-cutover: /);
    const tailscale = await runRollbackDrill({ probeUrl: undefined }, {
      render: renderer({ baseline: stageObjects('baseline', { config: { ...SHARED_CONFIG, TASKOID_AUTH_MODE: 'tailscale-single-owner' } }) }),
      fetch: noNetwork,
    });
    expect(find(tailscale, 'drill.tailscale').status).toBe('fail');
  });

  it('probes the public app and fails while it still serves', async () => {
    const requested: string[] = [];
    const serving: Fetch = async (input) => {
      requested.push(input);
      return Promise.resolve(new Response('{}', { status: input.endsWith(API_PATHS.config) ? 200 : 404 }));
    };
    const checks = await runRollbackDrill({ probeUrl: 'https://taskoid.owner.test' }, { render: renderer(), fetch: serving });
    expect(requested).toEqual([`https://taskoid.owner.test${API_PATHS.config}`, `https://taskoid.owner.test${AUTHORIZATION_SERVER_METADATA}`]);
    expect(find(checks, `drill.probe ${API_PATHS.config}`)).toEqual({
      name: `drill.probe ${API_PATHS.config}`,
      status: 'fail',
      detail: `https://taskoid.owner.test${API_PATHS.config} still answers 200: the public app is serving`,
    });
    expect(find(checks, `drill.probe ${AUTHORIZATION_SERVER_METADATA}`).status).toBe('ok');
  });

  it('passes the probe once the app answers nothing or an error', async () => {
    const down = await runRollbackDrill({ probeUrl: 'https://taskoid.owner.test' }, { render: renderer(), fetch: noNetwork });
    expect(down.filter((check) => check.name.startsWith('drill.probe')).map((check) => [check.status, check.detail])).toEqual([
      ['ok', `https://taskoid.owner.test${API_PATHS.config} is not served (unreachable (no request may leave))`],
      ['ok', `https://taskoid.owner.test${AUTHORIZATION_SERVER_METADATA} is not served (unreachable (no request may leave))`],
    ]);
    const unavailable = await runRollbackDrill({ probeUrl: 'https://taskoid.owner.test' }, { render: renderer(), fetch: async () => Promise.resolve(new Response('', { status: 503 })) });
    expect(unavailable.every((check) => check.status === 'ok')).toBe(true);
    const plain = await runRollbackDrill({ probeUrl: 'http://taskoid.owner.test' }, { render: renderer(), fetch: noNetwork });
    expect(find(plain, 'drill.probe')).toEqual({ name: 'drill.probe', status: 'fail', detail: 'the base URL must use https (plain http only on loopback)' });
  });

  it('prints the instant and durable rollback without running either', () => {
    expect(ROLLBACK_STEPS).toContain('flux suspend kustomization taskoid-app -n taskoid-gitops');
    expect(ROLLBACK_STEPS).toContain('kubectl -n taskoid scale deployment taskoid-web --replicas=0');
    expect(ROLLBACK_STEPS).toContain('--auth-stage baseline');
    expect(ROLLBACK_STEPS).toContain('flux resume kustomization taskoid-app -n taskoid-gitops');
  });
});
