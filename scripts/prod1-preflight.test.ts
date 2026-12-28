import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { type Check, failed, type Fetch } from './prod1-checks.js';
import {
  type BackupInspection,
  type CommandResult,
  discoveryUrl,
  type PreflightDeps,
  type PreflightOptions,
  REQUIRED_SECRET_KEYS,
  runPreflight,
} from './prod1-preflight.js';

const repoRoot = join(import.meta.dirname, '..');
const EXAMPLE = readFileSync(join(repoRoot, 'ops/k8s/overlays/prod-1/params.example.env'), 'utf8');
const ISSUER = 'https://issuer.together.test';
const NOW = new Date('2026-12-19T10:30:00Z');
const ARTIFACT = 'taskoid-20261219T100700Z-a1b2c3.dump.gpg';
const DIGEST = 'ab'.repeat(32);

const PARAMS: Record<string, string> = {
  TASKOID_HOST: 'taskoid.owner.test',
  TOGETHER_ISSUER_URL: ISSUER,
  TOGETHER_CLIENT_ID: 'taskoid-prod-1',
  OWNER_SUBJECT: 'together:owner-42',
  OWNER_USER_ID: 'usr_owner42',
  OWNER_WORKSPACE_ID: 'wsp_01kc000000e008000000000099',
  KUBE_API_ADDRESS: '192.0.2.11',
  POD_CIDR: '10.42.0.0/16',
  CLUSTER_ISSUER: 'letsencrypt-owner',
  DATABASE_HOST: 'managed-database',
  DATABASE_ENDPOINT: 'managed-database.owner.test',
  DATABASE_ADDRESS: '192.0.2.21',
  DATABASE_PORT: '5432',
  DATABASE_CA_BASE64: 'LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUJoekNDQVMyZ0F3SUJBZ0lVRy9lZm9hdG0yekR1T2JDN280V3ZhdzZ6U1FVd0NnWUlLb1pJemowRUF3SXcKR1RFWE1CVUdBMVVFQXd3T2IzUm9aWEl0WkdGMFlXSmhjMlV3SGhjTk1qWXhNakkyTVRnMU1qUTBXaGNOTXpZeApNakl6TVRnMU1qUTBXakFaTVJjd0ZRWURWUVFEREE1dmRHaGxjaTFrWVhSaFltRnpaVEJaTUJNR0J5cUdTTTQ5CkFnRUdDQ3FHU000OUF3RUhBMElBQkF0a1dGVGZJMEtiNnlwREdweDcvS1lhVTBMaUZLdEhvRXpYNDZZbXgvNzYKMDZtai8rTWZBcEV2aldnajFIUTRqNWptRC9NcUVLa0FFRkVraUdCTEI0aWpVekJSTUIwR0ExVWREZ1FXQkJUQQpXQ0xTaWtIaHBJaWxCaFlxQitrYW05V0dnVEFmQmdOVkhTTUVHREFXZ0JUQVdDTFNpa0hocElpbEJoWXFCK2thCm05V0dnVEFQQmdOVkhSTUJBZjhFQlRBREFRSC9NQW9HQ0NxR1NNNDlCQU1DQTBnQU1FVUNJUUQ2a2xVUWFPZncKK3dvWWdKTTR0ZHZGY0orSlNjY1JJNEw5UVBxNEhEWC9YZ0lnVkRraXdNa1ZlLzVHbGhiOGQwNG1oekN4WVk0VQpCeEloR2VrOFRlMDZmNHc9Ci0tLS0tRU5EIENFUlRJRklDQVRFLS0tLS0K',
  DATABASE_APP_ROLE: 'app__rw',
  DATABASE_BACKUP_ROLE: 'backup__ro',
};

const paramsText = (overrides: Record<string, string | undefined> = {}): string =>
  Object.entries({ ...PARAMS, ...overrides })
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

const DISCOVERY = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/oauth2/authorize`,
  token_endpoint: `${ISSUER}/oauth2/token`,
  userinfo_endpoint: `${ISSUER}/oauth2/userinfo`,
  jwks_uri: `${ISSUER}/oauth2/jwks`,
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['client_secret_basic'],
  id_token_signing_alg_values_supported: ['RS256'],
};

const JWKS = { keys: [{ kty: 'RSA', use: 'sig', alg: 'RS256', kid: 'k1', n: 'sXch', e: 'AQAB' }] };

type Served = Record<string, () => Response>;

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const issuerFetch = (overrides: Served = {}): Fetch & { readonly calls: string[] } => {
  const served: Served = {
    [`${ISSUER}/.well-known/openid-configuration`]: () => json(DISCOVERY),
    [DISCOVERY.jwks_uri]: () => json(JWKS),
    ...overrides,
  };
  const calls: string[] = [];
  const fetchImpl = async (input: string): Promise<Response> => {
    calls.push(input);
    return served[input]?.() ?? new Response('', { status: 404 });
  };
  return Object.assign(fetchImpl, { calls });
};

const hardened = (stage: string | undefined, container: Record<string, unknown>): Record<string, unknown> => ({
  metadata: { annotations: stage === undefined ? {} : { 'taskoid/auth-stage': stage } },
  spec: {
    automountServiceAccountToken: false,
    securityContext: { runAsNonRoot: true },
    containers: [{
      name: 'app',
      securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
      ...container,
    }],
  },
});

const CUTOVER_CONFIG: Record<string, string> = {
  TASKOID_AUTH_MODE: 'better-auth',
  SIGN_IN_POLICY: 'together-only',
  OAUTH_SERVER: 'on',
  SECURE_COOKIES: 'true',
  TENANT_CREATION: 'closed',
  APP_BASE_URL: 'https://<TASKOID_HOST>',
  TOGETHER_OIDC_ISSUER: '<TOGETHER_ISSUER_URL>',
  TOGETHER_OIDC_CLIENT_ID: '<TOGETHER_CLIENT_ID>',
  TOGETHER_OIDC_OWNER_SUBJECT: '<OWNER_SUBJECT>',
  TOGETHER_OIDC_OWNER_USER_ID: '<OWNER_USER_ID>',
  TOGETHER_OIDC_OWNER_WORKSPACE_ID: '<OWNER_WORKSPACE_ID>',
};

const webConfig = (data: Record<string, string>): Record<string, unknown> => ({
  apiVersion: 'v1',
  kind: 'ConfigMap',
  metadata: { name: 'taskoid-web-config', namespace: 'taskoid', annotations: { 'taskoid/auth-stage': 'cutover' } },
  data,
});

const webDeployment = (replicas: number, stage: string, envFrom: unknown[]): Record<string, unknown> => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  metadata: { name: 'taskoid-web', namespace: 'taskoid', annotations: { 'taskoid/auth-stage': stage } },
  spec: { replicas, template: hardened(stage, { envFrom }) },
});

const WEB_ENV_FROM = [{ configMapRef: { name: 'taskoid-web-config' } }, { secretRef: { name: 'taskoid-app-env' } }];

const cutoverObjects = (config: Record<string, string> = CUTOVER_CONFIG): Record<string, unknown>[] => [
  webConfig(config),
  webDeployment(1, 'cutover', WEB_ENV_FROM),
];

const CLIENT_SECRET_REF = { name: 'TOGETHER_OIDC_CLIENT_SECRET', valueFrom: { secretKeyRef: { name: 'taskoid-app-env', key: 'TOGETHER_OIDC_CLIENT_SECRET' } } };

const MIGRATE_CONFIG: Record<string, string> = {
  DB_DRIVER: 'node-postgres',
  APP_BASE_URL: 'https://<TASKOID_HOST>',
  TOGETHER_OIDC_ISSUER: '<TOGETHER_ISSUER_URL>',
  TOGETHER_OIDC_CLIENT_ID: '<TOGETHER_CLIENT_ID>',
  TOGETHER_OIDC_OWNER_SUBJECT: '<OWNER_SUBJECT>',
  TOGETHER_OIDC_OWNER_USER_ID: '<OWNER_USER_ID>',
  TOGETHER_OIDC_OWNER_WORKSPACE_ID: '<OWNER_WORKSPACE_ID>',
};

const MIGRATE_ENV_FROM = [{ configMapRef: { name: 'taskoid-migrate-config' } }, { secretRef: { name: 'taskoid-migrate-env' } }];
const LINK_COMMAND = ['sh', '-c', 'node server/adapters/db/migrate.js && node server/adapters/db/link-owner.js'];
const MIGRATE_ONLY = ['node', 'server/adapters/db/migrate.js'];

interface MigrateJob {
  readonly env?: unknown[];
  readonly envFrom?: unknown[];
  readonly command?: string[];
  readonly config?: Record<string, string>;
}

const migrateObjects = ({ env = [CLIENT_SECRET_REF], envFrom = MIGRATE_ENV_FROM, command = LINK_COMMAND, config = MIGRATE_CONFIG }: MigrateJob = {}): Record<string, unknown>[] => [
  { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'taskoid-migrate-config', namespace: 'taskoid' }, data: config },
  {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: { name: 'taskoid-migrate', namespace: 'taskoid' },
    spec: { template: hardened(undefined, { command, envFrom, env }) },
  },
];

const staged = (app: readonly unknown[], cutoverMigrate: readonly unknown[] = migrateObjects(), baselineMigrate: readonly unknown[] = migrateObjects({ command: MIGRATE_ONLY })): PreflightDeps['render'] =>
  (overlay) => {
    if (overlay === 'migrate') return rendered(baselineMigrate);
    return rendered(overlay === 'migrate-cutover' ? cutoverMigrate : app);
  };

const toYaml = (objects: readonly unknown[]): string => objects.map((object) => JSON.stringify(object)).join('\n---\n');

const rendered = (objects: readonly unknown[]): CommandResult => ({ status: 0, stdout: toYaml(objects), stderr: '' });

const realContract: PreflightDeps['listContract'] = (stage) => {
  const result = spawnSync('sh', [join(repoRoot, 'ops/k8s/scripts/create-secrets.sh'), '--list', ...(stage === 'own-accounts' ? ['--own-accounts'] : [])], { encoding: 'utf8' });
  return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
};

const clusterKeys = (context: string, namespace: string, name: string): CommandResult => {
  const keys = Object.entries(REQUIRED_SECRET_KEYS).find(([secret]) => secret === `${namespace}/${name}`)?.[1] ?? [];
  return { status: context === 'prod-1' ? 0 : 1, stdout: keys.map((key) => `${key}\n`).join(''), stderr: '' };
};

const backup = (overrides: Partial<Extract<BackupInspection, { kind: 'found' }>> = {}): BackupInspection => {
  const name = overrides.name ?? ARTIFACT;
  const sha256 = overrides.sha256 ?? DIGEST;
  return { kind: 'found', name, size: 4096, sha256, sidecar: `${sha256}  ${name}\n`, ...overrides };
};

const OPTIONS: PreflightOptions = {
  params: paramsText(),
  exampleParams: EXAMPLE,
  backupPath: `/tmp/${ARTIFACT}`,
  maxBackupAgeMinutes: 90,
  context: 'prod-1',
};

const depsWith = (overrides: Partial<PreflightDeps> = {}): PreflightDeps => ({
  fetch: issuerFetch(),
  render: (overlay) => (['app-cutover', 'migrate-cutover', 'migrate'].includes(overlay) ? staged(cutoverObjects())(overlay) : { status: 1, stdout: '', stderr: `no overlay ${overlay}` }),
  listContract: realContract,
  secretKeys: clusterKeys,
  inspectBackup: async () => Promise.resolve(backup()),
  now: () => NOW,
  ...overrides,
});

const preflight = async (options: Partial<PreflightOptions> = {}, deps: Partial<PreflightDeps> = {}): Promise<Check[]> =>
  runPreflight({ ...OPTIONS, ...options }, depsWith(deps));

const find = (checks: readonly Check[], name: string): Check => {
  const check = checks.find((entry) => entry.name === name);
  if (check === undefined) throw new Error(`no ${name} check`);
  return check;
};

const failing = (checks: readonly Check[]): string[] => checks.filter((check) => check.status === 'fail').map((check) => check.name);

describe('preflight-cutover', () => {
  it('passes against a compliant issuer, render, secret contract and fresh backup', async () => {
    const fetchImpl = issuerFetch();
    const checks = await preflight({}, { fetch: fetchImpl });
    expect(failing(checks)).toEqual([]);
    expect(failed(checks)).toBe(false);
    expect(checks.filter((check) => check.status === 'skip').map((check) => check.name)).toEqual(['owner-link.callback', 'owner-link.enrolment']);
    expect(checks.map((check) => check.name)).toEqual([
      'params.file',
      'params.KUBE_API_ADDRESS',
      'params.POD_CIDR',
      'params.CLUSTER_ISSUER',
      'params.DATABASE_HOST',
      'params.DATABASE_ENDPOINT',
      'params.DATABASE_ADDRESS',
      'params.DATABASE_PORT',
      'params.DATABASE_CA_BASE64',
      'params.DATABASE_APP_ROLE',
      'params.DATABASE_BACKUP_ROLE',
      'params.TASKOID_HOST',
      'params.TOGETHER_ISSUER_URL',
      'params.TOGETHER_CLIENT_ID',
      'params.OWNER_SUBJECT',
      'params.OWNER_USER_ID',
      'params.OWNER_WORKSPACE_ID',
      'oidc.discovery',
      'oidc.jwks',
      'manifest.render',
      'manifest.sign-in',
      'manifest.tailscale',
      'manifest.plain-secrets',
      'manifest.web',
      'manifest.hardening',
      'owner-link.migrate-job',
      'owner-link.baseline',
      'owner-link.callback',
      'owner-link.enrolment',
      'secrets.contract',
      'secrets.cluster',
      'backup.fresh',
    ]);
    expect(fetchImpl.calls).toEqual([`${ISSUER}/.well-known/openid-configuration`, DISCOVERY.jwks_uri]);
    expect(find(checks, 'params.OWNER_SUBJECT').detail).toBe('set, format accepted by the server');
  });

  it.each([
    '2001:db8::',
    '192.0.2.0/24',
    '0.0.0.0/0',
    '0.0.0.0',
    '192.0.2.10,192.0.2.11',
    'api.example.test',
    '192.0.2.10:6443',
    '999.0.0.1',
    '192.0.2',
    '192.0.2.10.1',
    '192.0.02.10',
  ])('refuses the malformed KUBE_API_ADDRESS %s without printing its value', async (address) => {
    const checks = await preflight({ params: paramsText({ KUBE_API_ADDRESS: address }) });
    expect(failing(checks)).toEqual(['params.KUBE_API_ADDRESS']);
    expect(find(checks, 'params.KUBE_API_ADDRESS')).toEqual({
      name: 'params.KUBE_API_ADDRESS',
      status: 'fail',
      detail: 'must be one canonical IPv4 address other than 0.0.0.0, without a port or CIDR suffix (ops/k8s/README.md §6)',
    });
  });

  it.each([undefined, ''])('refuses a missing or empty KUBE_API_ADDRESS (%s)', async (address) => {
    const checks = await preflight({ params: paramsText({ KUBE_API_ADDRESS: address }) });
    expect(failing(checks)).toEqual(['params.KUBE_API_ADDRESS']);
    expect(find(checks, 'params.KUBE_API_ADDRESS').detail).toBe('missing from the parameter file');
  });

  it.each([
    ['POD_CIDR', undefined], ['POD_CIDR', '10.42.0.0'], ['POD_CIDR', '0.0.0.0/0'], ['POD_CIDR', 'fd00::/64'],
    ['CLUSTER_ISSUER', undefined], ['CLUSTER_ISSUER', 'Not_A_Name'], ['CLUSTER_ISSUER', 'example-cluster-issuer'],
  ])('refuses %s=%s, which promote.sh would stop on or the server would refuse', async (key, value) => {
    expect(failing(await preflight({ params: paramsText({ [key]: value }) }))).toEqual([`params.${key}`]);
  });

  it('refuses the example KUBE_API_ADDRESS and accepts a canonical replacement without printing it', async () => {
    const example = await preflight({ params: paramsText({ KUBE_API_ADDRESS: '192.0.2.10' }) });
    expect(failing(example)).toEqual(['params.KUBE_API_ADDRESS']);
    expect(find(example, 'params.KUBE_API_ADDRESS').detail).toBe('still holds the params.example.env value');
    const accepted = await preflight();
    expect(find(accepted, 'params.KUBE_API_ADDRESS')).toEqual({ name: 'params.KUBE_API_ADDRESS', status: 'ok', detail: 'set, format accepted by the server' });
  });

  it('fails closed on an http issuer and never fetches it', async () => {
    const fetchImpl = issuerFetch();
    const checks = await preflight({ params: paramsText({ TOGETHER_ISSUER_URL: 'http://issuer.together.test' }) }, { fetch: fetchImpl });
    expect(find(checks, 'params.TOGETHER_ISSUER_URL')).toEqual({ name: 'params.TOGETHER_ISSUER_URL', status: 'fail', detail: 'must use https, not http' });
    expect(find(checks, 'oidc.discovery').status).toBe('skip');
    expect(fetchImpl.calls).toEqual([]);
    expect(failed(checks)).toBe(true);
  });

  it.each([
    ['https://issuer.together.test:8443', 'must use port 443, the only port web-egress opens'],
    ['https://user:pw@issuer.together.test', 'must not carry credentials'],
    ['https://issuer.together.test/?tenant=a', 'holds a character promote.sh refuses'],
    ['issuer.together.test', 'is not a URL'],
  ])('refuses the issuer %s', async (issuer, detail) => {
    const checks = await preflight({ params: paramsText({ TOGETHER_ISSUER_URL: issuer }) });
    expect(find(checks, 'params.TOGETHER_ISSUER_URL').detail).toBe(detail);
  });

  it.each([
    ['an issuer that differs', { issuer: `${ISSUER}/` }, `issuer ${ISSUER}/ differs from ${ISSUER}`],
    ['an http endpoint', { token_endpoint: 'http://issuer.together.test/oauth2/token' }, 'token_endpoint leaves the issuer origin'],
    ['an endpoint on another origin', { jwks_uri: 'https://keys.elsewhere.test/jwks' }, 'jwks_uri leaves the issuer origin'],
    ['a missing token endpoint', { token_endpoint: undefined }, 'token_endpoint is missing'],
    ['no PKCE S256', { code_challenge_methods_supported: ['plain'] }, 'PKCE S256 is not offered'],
    ['no secret client authentication', { token_endpoint_auth_methods_supported: ['private_key_jwt'] }, 'neither client_secret_basic nor client_secret_post is offered'],
    ['only HMAC ID tokens', { id_token_signing_alg_values_supported: ['HS256'] }, 'no ID token algorithm out of RS256, PS256, ES256, EdDSA is offered'],
    ['an endpoint that is not a URL', { end_session_endpoint: 'logout' }, 'end_session_endpoint is not a URL'],
  ])('fails discovery on %s', async (_label, change, problem) => {
    const checks = await preflight({}, { fetch: issuerFetch({ [`${ISSUER}/.well-known/openid-configuration`]: () => json({ ...DISCOVERY, ...change }) }) });
    expect(find(checks, 'oidc.discovery').status).toBe('fail');
    expect(find(checks, 'oidc.discovery').detail).toContain(problem);
    expect(find(checks, 'oidc.jwks').status).toBe('skip');
  });

  it('fails discovery that redirects, errors, or is not provider metadata', async () => {
    const redirect = await preflight({}, { fetch: issuerFetch({ [`${ISSUER}/.well-known/openid-configuration`]: () => new Response(null, { status: 302, headers: { location: 'http://evil.test/' } }) }) });
    expect(find(redirect, 'oidc.discovery').detail).toBe(`${ISSUER}/.well-known/openid-configuration: HTTP 302`);
    const offline = await preflight({}, { fetch: async () => Promise.reject(new Error('getaddrinfo ENOTFOUND issuer.together.test')) });
    expect(find(offline, 'oidc.discovery').detail).toContain('unreachable (getaddrinfo ENOTFOUND issuer.together.test)');
    const html = await preflight({}, { fetch: issuerFetch({ [`${ISSUER}/.well-known/openid-configuration`]: () => new Response('<html>', { status: 200 }) }) });
    expect(find(html, 'oidc.discovery').detail).toBe('the discovery document is not an OpenID provider metadata object');
    expect(discoveryUrl('https://issuer.together.test/realms/taskoid/')).toBe('https://issuer.together.test/realms/taskoid/.well-known/openid-configuration');
  });

  it.each([
    ['a private RSA member', { keys: [{ ...JWKS.keys[0], d: 'secret' }] }, 'key 0 publishes private members d'],
    ['a symmetric key', { keys: [{ kty: 'oct', alg: 'HS256', k: 'c2VjcmV0' }] }, 'key 0 publishes private members k; key 0 uses HS256; no RSA, EC or OKP signing key is published'],
    ['no signing key', { keys: [{ ...JWKS.keys[0], use: 'enc' }] }, 'no RSA, EC or OKP signing key is published'],
    ['a document without keys', { issuer: ISSUER }, 'the JWKS is not a {"keys": [...]} document'],
  ])('fails the JWKS on %s', async (_label, document, problem) => {
    const checks = await preflight({}, { fetch: issuerFetch({ [DISCOVERY.jwks_uri]: () => json(document) }) });
    expect(find(checks, 'oidc.discovery').status).toBe('ok');
    expect(find(checks, 'oidc.jwks')).toEqual({ name: 'oidc.jwks', status: 'fail', detail: problem });
  });

  it('fails the JWKS when it cannot be fetched', async () => {
    const checks = await preflight({}, { fetch: issuerFetch({ [DISCOVERY.jwks_uri]: () => new Response('', { status: 500 }) }) });
    expect(find(checks, 'oidc.jwks').detail).toBe(`${DISCOVERY.jwks_uri}: HTTP 500`);
  });

  it('fails closed when TOKEN_PEPPERS is missing from the secret contract or the cluster', async () => {
    const contract = realContract('cutover');
    const withoutPeppers = { ...contract, stdout: contract.stdout.split('\n').filter((line) => !line.endsWith(' TOKEN_PEPPERS')).join('\n') };
    const listed = await preflight({}, { listContract: () => withoutPeppers });
    expect(failing(listed)).toEqual(['secrets.contract']);
    expect(find(listed, 'secrets.contract').detail).toBe('taskoid/taskoid-app-env lacks TOKEN_PEPPERS');

    const inCluster = await preflight({}, {
      secretKeys: (context, namespace, name) => {
        const result = clusterKeys(context, namespace, name);
        return name === 'taskoid-app-env' ? { ...result, stdout: result.stdout.replace('TOKEN_PEPPERS\n', '') } : result;
      },
    });
    expect(failing(inCluster)).toEqual(['secrets.cluster']);
    expect(find(inCluster, 'secrets.cluster').detail).toBe('taskoid/taskoid-app-env lacks TOKEN_PEPPERS');
  });

  it('reports unreadable cluster secrets and skips the cluster without a context', async () => {
    const unreadable = await preflight({ context: 'staging-1' });
    expect(find(unreadable, 'secrets.cluster').detail).toContain('taskoid/taskoid-app-env unreadable (exit 1)');
    expect(find(unreadable, 'secrets.cluster').detail).not.toContain('lacks');
    const offline = await preflight({ context: undefined });
    expect(find(offline, 'secrets.cluster').status).toBe('skip');
    const broken = await preflight({}, { listContract: () => ({ status: 2, stdout: '', stderr: 'create-secrets: unknown flag' }) });
    expect(find(broken, 'secrets.contract').detail).toBe('create-secrets.sh --list failed: create-secrets: unknown flag');
  });

  it('fails a cutover render that keeps Tailscale, plain secrets, a dormant OAuth server or weak pods', async () => {
    const tailscale = await preflight({}, { render: staged(cutoverObjects({ ...CUTOVER_CONFIG, TASKOID_AUTH_MODE: 'tailscale-single-owner' })) });
    expect(failing(tailscale)).toEqual(['manifest.sign-in', 'manifest.tailscale']);
    expect(find(tailscale, 'manifest.sign-in').detail).toBe('TASKOID_AUTH_MODE is tailscale-single-owner, expected better-auth');

    const plain = await preflight({}, { render: staged([...cutoverObjects({ ...CUTOVER_CONFIG, TOKEN_PEPPERS: '1:abc' }), { apiVersion: 'v1', kind: 'Secret', metadata: { name: 'taskoid-app-env' } }]) });
    expect(find(plain, 'manifest.plain-secrets').detail).toBe('Secret/taskoid-app-env is rendered into git; ConfigMap/taskoid-web-config holds TOKEN_PEPPERS');

    const dormant = await preflight({}, { render: staged(cutoverObjects({ ...CUTOVER_CONFIG, OAUTH_SERVER: 'off', SECURE_COOKIES: 'false' })) });
    expect(find(dormant, 'manifest.sign-in').detail).toBe('OAUTH_SERVER is off, expected on; SECURE_COOKIES is false, expected true');

    const weak = cutoverObjects();
    weak[1] = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'taskoid-web' },
      spec: { replicas: 0, template: { metadata: { annotations: { 'taskoid/auth-stage': 'baseline' } }, spec: { containers: [{ name: 'app', envFrom: [WEB_ENV_FROM[0]] }] } } },
    };
    const weakened = await preflight({}, { render: staged(weak) });
    expect(find(weakened, 'manifest.web').detail).toBe('taskoid-web runs 0 replicas; the pod template auth stage is baseline, not cutover; taskoid-web does not load taskoid-app-env');
    expect(find(weakened, 'manifest.hardening').detail).toContain('Deployment/taskoid-web does not require a non-root user');
    expect(find(weakened, 'manifest.hardening').detail).toContain('Deployment/taskoid-web/app keeps Linux capabilities');
  });

  it('fails a render that is missing its objects or does not build', async () => {
    const empty = await preflight({}, { render: staged([{ apiVersion: 'v1', kind: 'Service', metadata: { name: 'taskoid-web' } }], []) });
    expect(find(empty, 'manifest.sign-in').detail).toBe('ConfigMap/taskoid-web-config is missing');
    expect(find(empty, 'manifest.web').detail).toBe('Deployment/taskoid-web is missing');
    expect(find(empty, 'owner-link.migrate-job').detail).toBe('the render holds no objects');
    const broken = await preflight({}, { render: () => ({ status: 1, stdout: '', stderr: 'accumulating resources: missing file\n' }) });
    expect(find(broken, 'manifest.render').detail).toBe('kubectl kustomize overlays/prod-1/app-cutover failed: accumulating resources: missing file');
    expect(find(broken, 'owner-link.migrate-job').detail).toBe('kubectl kustomize overlays/prod-1/migrate-cutover failed: accumulating resources: missing file');
    expect(find(broken, 'owner-link.baseline').detail).toBe('kubectl kustomize overlays/prod-1/migrate failed: accumulating resources: missing file');
  });

  it('fails the owner link when the migrate Job cannot read the client secret or the owner block', async () => {
    const checks = await preflight({}, { render: staged(cutoverObjects(), migrateObjects({ env: [] })) });
    expect(find(checks, 'owner-link.migrate-job').detail).toBe('the migrate Job does not read TOGETHER_OIDC_CLIENT_SECRET from taskoid-app-env');
    const unloaded = await preflight({}, { render: staged(cutoverObjects(), migrateObjects({ envFrom: [{ configMapRef: { name: 'taskoid-web-config' } }] })) });
    expect(find(unloaded, 'owner-link.migrate-job').detail).toBe('the migrate Job does not load taskoid-migrate-config; the migrate Job does not load taskoid-migrate-env');
    const drifted = await preflight({}, { render: staged(cutoverObjects(), migrateObjects({ config: { ...MIGRATE_CONFIG, TOGETHER_OIDC_OWNER_SUBJECT: 'another-subject', TOGETHER_OIDC_OWNER_USER_ID: 'usr_other' } })) });
    expect(find(drifted, 'owner-link.migrate-job').detail).toBe('TOGETHER_OIDC_OWNER_SUBJECT does not match OWNER_SUBJECT; TOGETHER_OIDC_OWNER_USER_ID does not match OWNER_USER_ID');
  });

  it('links the owner only in the cutover migrate Job, never in the baseline one', async () => {
    const unlinked = await preflight({}, { render: staged(cutoverObjects(), migrateObjects({ command: MIGRATE_ONLY })) });
    expect(failing(unlinked)).toEqual(['owner-link.migrate-job']);
    expect(find(unlinked, 'owner-link.migrate-job').detail).toBe('the cutover migrate Job does not run db:link-owner');
    const early = await preflight({}, { render: staged(cutoverObjects(), migrateObjects(), migrateObjects()) });
    expect(failing(early)).toEqual(['owner-link.baseline']);
    expect(find(early, 'owner-link.baseline').detail).toBe('the baseline migrate Job runs db:link-owner');
  });

  it.each(['example-owner-subject', 'PLACEHOLDER', 'owner-subject-pending', 'TODO', 'tbd-after-enrolment', 'unknown'])('refuses the placeholder subject %s before db:link-owner can pin it', async (subject) => {
    const checks = await preflight({ params: paramsText({ OWNER_SUBJECT: subject }) });
    expect(failing(checks)).toEqual(['params.OWNER_SUBJECT', 'owner-link.migrate-job']);
    expect(find(checks, 'params.OWNER_SUBJECT').detail).toBe('looks like a placeholder; db:link-owner would pin it for good, read the real subject first (ops/k8s/README.md §12 step 11)');
    expect(find(checks, 'owner-link.migrate-job').detail).toBe('TOGETHER_OIDC_OWNER_SUBJECT is a placeholder');
  });

  it.each(['248289761001', 'f47ac10b-58cc-4372-a567-0e02b2c3d479', 'user:5f7c8ec7c33c6c004bbafe82', 'a1todob2'])('accepts the real-looking subject %s', async (subject) => {
    const checks = await preflight({ params: paramsText({ OWNER_SUBJECT: subject }) });
    expect(failing(checks)).toEqual([]);
  });

  it('refuses a duplicate OWNER_SUBJECT before validating or rendering anything', async () => {
    const render = vi.fn(depsWith().render);
    const fetchImpl = issuerFetch();
    const checks = await preflight({ params: `${paramsText({ OWNER_SUBJECT: 'example-owner-subject' })}\nOWNER_SUBJECT=together:owner-42` }, { render, fetch: fetchImpl });
    expect(checks).toEqual([{ name: 'params.file', status: 'fail', detail: 'OWNER_SUBJECT is set more than once (again on line 17); keep exactly one value' }]);
    expect(failed(checks)).toBe(true);
    expect(render).not.toHaveBeenCalled();
    expect(fetchImpl.calls).toEqual([]);
  });

  it('refuses parameters copied from params.example.env, malformed or missing', async () => {
    const example = await preflight({ params: EXAMPLE });
    expect(failing(example)).toEqual(expect.arrayContaining(['params.TASKOID_HOST', 'params.TOGETHER_CLIENT_ID', 'params.OWNER_WORKSPACE_ID']));
    expect(find(example, 'params.TOGETHER_CLIENT_ID').detail).toBe('still holds the params.example.env value');
    const malformed = await preflight({ params: `${paramsText({ OWNER_USER_ID: undefined, OWNER_SUBJECT: 'owner subject', OWNER_WORKSPACE_ID: 'wsp_x', TASKOID_HOST: 'Taskoid.Owner' })}\nnot a pair` });
    expect(find(malformed, 'params.file').detail).toBe('line 16 is not KEY=value');
    expect(find(malformed, 'params.OWNER_USER_ID').detail).toBe('missing from the parameter file');
    expect(find(malformed, 'params.OWNER_SUBJECT').detail).toBe('holds a character promote.sh refuses');
    expect(find(malformed, 'params.OWNER_WORKSPACE_ID').detail).toBe('is not a wsp_ public id');
    expect(find(malformed, 'params.TASKOID_HOST').detail).toBe('is not a lowercase DNS name');
    expect(find(malformed, 'manifest.sign-in').detail).toContain('TOGETHER_OIDC_OWNER_USER_ID is <OWNER_USER_ID>, expected a parameter value');
  });

  it.each([
    ['a stale artifact', backup({ name: 'taskoid-20261219T070700Z-a1b2c3.dump.gpg' }), 'taskoid-20261219T070700Z-a1b2c3.dump.gpg is 203 minutes old, the limit is 90'],
    ['an artifact dated in the future', backup({ name: 'taskoid-20261219T120000Z-a1b2c3.dump.gpg' }), 'taskoid-20261219T120000Z-a1b2c3.dump.gpg is dated in the future'],
    ['an empty artifact', backup({ size: 0 }), `${ARTIFACT} is empty`],
    ['a missing checksum', backup({ sidecar: undefined }), `${ARTIFACT}.sha256 is missing`],
    ['a checksum of another file', backup({ sidecar: `${'cd'.repeat(32)}  ${ARTIFACT}\n` }), `${ARTIFACT}.sha256 does not match the artifact`],
    ['a foreign file name', backup({ name: 'dump.sql' }), 'dump.sql is not a backup artifact name'],
    ['an unreadable artifact', { kind: 'missing', message: 'cannot read the backup artifact /tmp/x' } as const, 'cannot read the backup artifact /tmp/x'],
  ])('fails the backup gate on %s', async (_label, inspection, problem) => {
    const checks = await preflight({}, { inspectBackup: async () => Promise.resolve(inspection) });
    expect(failing(checks)).toEqual(['backup.fresh']);
    expect(find(checks, 'backup.fresh').detail).toBe(problem);
  });

  it('accepts an artifact of the shared backup job', async () => {
    const name = 'taskoid--20261219T100700Z.dump.gpg';
    const checks = await preflight({}, { inspectBackup: async () => Promise.resolve(backup({ name, sidecar: `${DIGEST}  ${name}\n` })) });
    expect(find(checks, 'backup.fresh').status).toBe('ok');
  });

  it.each([
    ['DATABASE_HOST', 'db.example.test'], ['DATABASE_ENDPOINT', 'database'], ['DATABASE_ADDRESS', '192.0.2.21/32'], ['DATABASE_PORT', 'postgres'],
    ['DATABASE_PORT', '65536'], ['DATABASE_CA_BASE64', 'QQ=='], ['DATABASE_CA_BASE64', Buffer.from('-----BEGIN CERTIFICATE-----\nQQ==\n-----END CERTIFICATE-----\n').toString('base64')],
    ['DATABASE_APP_ROLE', 'app@rw'], ['DATABASE_APP_ROLE', '1app'], ['DATABASE_BACKUP_ROLE', 'app__rw'], ['DATABASE_BACKUP_ROLE', '-ro'],
  ])('refuses %s=%s', async (key, value) => {
    expect(failing(await preflight({ params: paramsText({ [key]: value }) }))).toEqual([`params.${key}`]);
  });

  it('fails the backup gate when no artifact is given', async () => {
    const checks = await preflight({ backupPath: undefined });
    expect(find(checks, 'backup.fresh')).toEqual({ name: 'backup.fresh', status: 'fail', detail: 'no --backup given: download the newest off-site artifact and its .sha256 first' });
  });
});

describe('preflight-cutover --auth-stage own-accounts', () => {
  const OWN_CONFIG: Record<string, string> = {
    TASKOID_AUTH_MODE: 'better-auth', SIGN_IN_POLICY: 'closed-registration', EMAIL_TRANSPORT: 'none', OAUTH_SERVER: 'on',
    SECURE_COOKIES: 'true', TENANT_CREATION: 'closed', APP_BASE_URL: 'https://<TASKOID_HOST>',
  };
  const TOGETHER_FREE = paramsText({
    TOGETHER_ISSUER_URL: undefined, TOGETHER_CLIENT_ID: undefined, OWNER_SUBJECT: undefined, OWNER_USER_ID: undefined, OWNER_WORKSPACE_ID: undefined,
  });
  const MIGRATE: MigrateJob = { env: [], command: MIGRATE_ONLY, config: { DB_DRIVER: 'node-postgres' } };
  const render = (config: Record<string, string> = OWN_CONFIG, migrate: MigrateJob = MIGRATE, stage = 'own-accounts', replicas = 1): PreflightDeps['render'] => (overlay) => {
    if (overlay === 'app-own-accounts') return rendered([webConfig(config), webDeployment(replicas, stage, WEB_ENV_FROM)]);
    return overlay === 'migrate-own-accounts' ? rendered(migrateObjects(migrate)) : { status: 1, stdout: '', stderr: `no overlay ${overlay}` };
  };
  const withoutTogetherSecret: PreflightDeps['secretKeys'] = (context, namespace, name) => {
    const result = clusterKeys(context, namespace, name);
    return { ...result, stdout: result.stdout.replace('TOGETHER_OIDC_CLIENT_SECRET\n', '') };
  };
  const ownAccounts = async (deps: Partial<PreflightDeps> = {}, options: Partial<PreflightOptions> = {}): Promise<Check[]> =>
    preflight({ authStage: 'own-accounts', params: TOGETHER_FREE, backupPath: undefined, ...options }, { render: render(), secretKeys: withoutTogetherSecret, ...deps });

  it('passes an empty start without any Together or owner parameter, secret, request or backup', async () => {
    const fetchImpl = issuerFetch();
    const checks = await ownAccounts({ fetch: fetchImpl });
    expect(failing(checks)).toEqual([]);
    expect(fetchImpl.calls).toEqual([]);
    expect(checks.filter((check) => /TOGETHER|OWNER|oidc|owner-link/.test(check.name))).toEqual([]);
    expect(checks.filter((check) => check.status === 'skip').map((check) => check.name)).toEqual(['backup.fresh']);
    expect(find(checks, 'migrate.job').status).toBe('ok');
  });

  it('still checks a backup that is given and every shared parameter', async () => {
    const stale = await ownAccounts({ inspectBackup: async () => Promise.resolve(backup({ size: 0 })) }, { backupPath: `/tmp/${ARTIFACT}` });
    expect(failing(stale)).toEqual(['backup.fresh']);
    expect(failing(await ownAccounts({}, { params: TOGETHER_FREE.replace(/^DATABASE_APP_ROLE=.*$/m, '') }))).toEqual(['params.DATABASE_APP_ROLE']);
  });

  it.each<readonly [string, PreflightDeps['render'], string[]]>([
    ['open registration', render({ ...OWN_CONFIG, SIGN_IN_POLICY: 'open' }), ['manifest.sign-in']],
    ['a mail transport nobody configured', render({ ...OWN_CONFIG, EMAIL_TRANSPORT: 'smtp' }), ['manifest.sign-in']],
    ['a leftover Together key', render({ ...OWN_CONFIG, TOGETHER_OIDC_ISSUER: ISSUER }), ['manifest.sign-in']],
    ['another stage', render(OWN_CONFIG, MIGRATE, 'cutover'), ['manifest.web']],
    ['a stopped web', render(OWN_CONFIG, MIGRATE, 'own-accounts', 0), ['manifest.web']],
    ['a migrate Job that links an owner', render(OWN_CONFIG, { ...MIGRATE, command: LINK_COMMAND }), ['migrate.job']],
    ['a migrate Job that needs the client secret', render(OWN_CONFIG, { ...MIGRATE, env: [CLIENT_SECRET_REF] }), ['migrate.job']],
    ['a migrate ConfigMap with Together keys', render(OWN_CONFIG, { ...MIGRATE, config: MIGRATE_CONFIG }), ['migrate.job']],
    ['a failed migrate render', (overlay) => (overlay === 'app-own-accounts' ? render()(overlay) : { status: 1, stdout: '', stderr: 'broken' }), ['migrate.job']],
  ])('fails on %s', async (_name, broken, expected) => {
    expect(failing(await ownAccounts({ render: broken }))).toEqual(expected);
  });
});
