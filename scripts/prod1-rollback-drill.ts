import { join } from 'node:path';

import { API_PATHS } from '@taskoid/contract';

import { type Check, describeProbe, fail, type Fetch, ok, type Probe, probe, problems } from './prod1-checks.js';
import {
  AUTH_STAGE_ANNOTATION,
  configMapData,
  deploymentOf,
  type Manifest,
  parseManifests,
  type ServingStage,
  STAGE_SIGN_IN_POLICY,
  WEB_CONFIG,
  WEB_DEPLOYMENT,
} from './prod1-manifests.js';
import { BASELINE_OVERLAY, type CommandResult, CUTOVER_OVERLAY, OWN_ACCOUNTS_OVERLAY, OWN_ACCOUNTS_STOPPED_OVERLAY } from './prod1-preflight.js';
import { AUTHORIZATION_SERVER_METADATA, verifyOrigin } from './prod1-verify.js';

export interface RollbackOptions {
  readonly probeUrl: string | undefined;
  readonly expectTailnet?: string;
  readonly authStage?: ServingStage;
}

export interface RollbackDeps {
  readonly readText: (path: string) => string | undefined;
  readonly render: (overlay: string) => CommandResult;
  readonly fetch: Fetch;
}

const DURABLE_ROLLBACK = '<taskoid checkout>/ops/k8s/scripts/rollback-cutover.sh --context <context> --digest sha256:<digest> --sha <commit> --params <params file>';

const INSTANT_ROLLBACK = [
  'Instant rollback (owner, seconds, nothing to render):',
  '  flux --context <context> suspend kustomization taskoid-app -n taskoid-gitops &&',
  `  kubectl --context <context> -n taskoid scale deployment ${WEB_DEPLOYMENT} --replicas=0`,
];

export const ROLLBACK_STEPS = [
  ...INSTANT_ROLLBACK,
  'Durable rollback (owner, in a clean clone of the production repository). Run exactly one:',
  '  with the tailnet listener:',
  `    ${DURABLE_ROLLBACK} --with-tailnet`,
  '  explicitly remove any tailnet listener:',
  `    ${DURABLE_ROLLBACK} --without-tailnet`,
].join('\n');

export const OWN_ACCOUNTS_ROLLBACK_STEPS = [
  ...INSTANT_ROLLBACK,
  'Durable rollback (owner, in a clean clone of the production repository):',
  `    ${DURABLE_ROLLBACK} --own-accounts`,
].join('\n');

const keyOf = (manifest: Manifest): string => `${manifest.kind}/${manifest.name}`;

const strip = (value: unknown, drop: (path: readonly string[]) => boolean, path: readonly string[] = []): unknown => {
  if (Array.isArray(value)) return value.map((item: unknown, index) => strip(item, drop, [...path, String(index)]));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !drop([...path, key]))
    .map(([key, item]: [string, unknown]) => [key, strip(item, drop, [...path, key])]));
};

const stageFields = (manifest: Manifest) => (path: readonly string[]): boolean => {
  const dotted = path.join('.');
  if (path.at(-1) === AUTH_STAGE_ANNOTATION && path.at(-2) === 'annotations') return true;
  if (manifest.kind === 'ConfigMap' && manifest.name === WEB_CONFIG && dotted === 'data.OAUTH_SERVER') return true;
  return manifest.kind === 'Deployment' && manifest.name === WEB_DEPLOYMENT && dotted === 'spec.replicas';
};

const normalized = (manifest: Manifest): string => JSON.stringify(strip(manifest.raw, stageFields(manifest)));

export const stageDifferences = (baseline: readonly Manifest[], cutover: readonly Manifest[]): string[] => {
  const before = new Map(baseline.map((manifest) => [keyOf(manifest), manifest]));
  const after = new Map(cutover.map((manifest) => [keyOf(manifest), manifest]));
  const found: string[] = [];
  for (const key of before.keys()) if (!after.has(key)) found.push(`${key} exists only in the baseline`);
  for (const [key, manifest] of after) {
    const previous = before.get(key);
    if (previous === undefined) found.push(`${key} exists only in the cutover`);
    else if (normalized(previous) !== normalized(manifest)) found.push(`${key} differs beyond the auth stage`);
  }
  return found;
};

type DrilledStage = 'baseline' | ServingStage | 'own-accounts-stopped';

export const stageProblems = (manifests: readonly Manifest[], stage: DrilledStage): string[] => {
  const web = deploymentOf(manifests, WEB_DEPLOYMENT);
  const config = configMapData(manifests, WEB_CONFIG);
  if (web === undefined || config === undefined) return [`${stage}: ${WEB_DEPLOYMENT} or ${WEB_CONFIG} is missing`];
  const found: string[] = [];
  const annotated = web.template.metadata?.annotations?.[AUTH_STAGE_ANNOTATION];
  const serving = stage === 'baseline' ? undefined : stage === 'cutover' ? stage : 'own-accounts';
  const stopped = stage === 'baseline' || stage === 'own-accounts-stopped';
  if (annotated !== (serving ?? stage)) found.push(`${stage}: the pod template is annotated ${annotated ?? 'without a stage'}`);
  const oauthServer = config['OAUTH_SERVER'] ?? 'off';
  if (stopped && web.replicas !== 0) found.push(`${stage}: ${WEB_DEPLOYMENT} runs ${web.replicas} replicas, expected 0`);
  if (!stopped && web.replicas < 1) found.push(`${stage}: ${WEB_DEPLOYMENT} runs no replica`);
  if (oauthServer !== (serving === undefined ? 'off' : 'on')) found.push(`${stage}: OAUTH_SERVER is ${oauthServer}`);
  if (serving !== undefined && config['SIGN_IN_POLICY'] !== STAGE_SIGN_IN_POLICY[serving]) {
    found.push(`${stage}: SIGN_IN_POLICY is ${config['SIGN_IN_POLICY'] ?? 'unset'}`);
  }
  return found;
};

const renderStage = (render: RollbackDeps['render'], overlay: string): { text: string; manifests: readonly Manifest[] } | string => {
  const result = render(overlay);
  if (result.status !== 0) return `kubectl kustomize overlays/prod-1/${overlay} failed: ${result.stderr.trim()}`;
  const parsed = parseManifests(result.stdout);
  return parsed.kind === 'ok' ? { text: result.stdout, manifests: parsed.manifests } : `overlays/prod-1/${overlay}: ${parsed.message}`;
};

const INGRESS_NO_BACKEND_STATUSES: ReadonlySet<number> = new Set([502, 503]);

const noBackendProblem = (result: Probe): string | undefined => {
  if (result.kind === 'error') return `${describeProbe(result)}: nothing proves the ingress answers without a backend`;
  if (!INGRESS_NO_BACKEND_STATUSES.has(result.status)) return `HTTP ${result.status}, expected the ingress no-backend 503 or 502`;
  if (result.headers.has('x-request-id')) return `HTTP ${result.status} carries X-Request-Id: the Taskoid app answered`;
  if (/json/i.test(result.headers.get('content-type') ?? '')) return `HTTP ${result.status} is JSON: the Taskoid app answered`;
  return undefined;
};

const probeChecks = async (probeUrl: string, fetchImpl: Fetch): Promise<Check[]> => {
  const target = verifyOrigin(probeUrl);
  if (target.kind === 'error') return [fail('drill.probe', target.message)];
  const { origin } = target.url;
  return Promise.all([API_PATHS.config, AUTHORIZATION_SERVER_METADATA].map(async (path) => {
    const result = await probe(fetchImpl, `${origin}${path}`);
    const name = `drill.probe ${path}`;
    const problem = noBackendProblem(result);
    return problem === undefined
      ? ok(name, `${origin}${path} answers ${describeProbe(result)} from the ingress with no backend`)
      : fail(name, `${origin}${path}: ${problem}`);
  }));
};

const DRILLS = {
  cutover: {
    stopped: { stage: 'baseline', overlay: BASELINE_OVERLAY, passed: `${WEB_DEPLOYMENT} at 0 replicas, OAUTH_SERVER off` },
    serving: { stage: 'cutover', overlay: CUTOVER_OVERLAY, passed: `${WEB_DEPLOYMENT} running, together-only, OAUTH_SERVER on` },
  },
  'own-accounts': {
    stopped: { stage: 'own-accounts-stopped', overlay: OWN_ACCOUNTS_STOPPED_OVERLAY, passed: `${WEB_DEPLOYMENT} at 0 replicas, closed-registration` },
    serving: { stage: 'own-accounts', overlay: OWN_ACCOUNTS_OVERLAY, passed: `${WEB_DEPLOYMENT} running, closed-registration, OAUTH_SERVER on` },
  },
} as const satisfies Record<ServingStage, Record<'stopped' | 'serving', { stage: DrilledStage; overlay: string; passed: string }>>;

export const runRollbackDrill = async (options: RollbackOptions, deps: RollbackDeps): Promise<Check[]> => {
  const authStage = options.authStage ?? 'cutover';
  const plan = DRILLS[authStage];
  const before = renderStage(deps.render, plan.stopped.overlay);
  const after = renderStage(deps.render, plan.serving.overlay);
  if (typeof before === 'string' || typeof after === 'string') {
    return [fail('drill.render', [before, after].filter((entry) => typeof entry === 'string').join('; '))];
  }
  const tailscale = [before, after].some(({ text }) => text.includes('tailscale-single-owner'));
  const checks = [
    ok('drill.render', `overlays/prod-1/${plan.stopped.overlay} renders ${before.manifests.length} objects, overlays/prod-1/${plan.serving.overlay} ${after.manifests.length}`),
    problems(`drill.${plan.stopped.stage}`, stageProblems(before.manifests, plan.stopped.stage), plan.stopped.passed),
    problems(`drill.${plan.serving.stage}`, stageProblems(after.manifests, plan.serving.stage), plan.serving.passed),
    problems('drill.diff', stageDifferences(before.manifests, after.manifests), 'the two stages differ only in replicas, OAUTH_SERVER and the auth-stage annotation'),
    tailscale ? fail('drill.tailscale', 'a stage renders tailscale-single-owner') : ok('drill.tailscale', 'neither stage renders tailscale-single-owner'),
  ];
  if (options.expectTailnet !== undefined) {
    if (authStage !== 'cutover') {
      checks.push(fail('drill.tailnet', '--expect-tailnet is for --auth-stage cutover only; own-accounts has no tailnet listener'));
    } else {
      const path = join(options.expectTailnet, 'tailnet.yaml');
      const tailnet = deps.readText(path);
      checks.push(tailnet === undefined || tailnet.trim() === ''
        ? fail('drill.tailnet', `${path} is missing, unreadable or empty; promote with --with-tailnet to preserve the listener`)
        : ok('drill.tailnet', `${path} is present in the promoted app directory`));
    }
  }
  return options.probeUrl === undefined ? checks : [...checks, ...(await probeChecks(options.probeUrl, deps.fetch))];
};
