import { X509Certificate } from 'node:crypto';

import { z } from 'zod';

import { DATABASE_ROLE } from '../server/core/config.js';

import { type Check, describeProbe, fail, type Fetch, ok, parseJson, probe, problems, skip } from './prod1-checks.js';
import {
  APP_ENV_SECRET,
  APP_NAMESPACE,
  AUTH_STAGE_ANNOTATION,
  annotationsOf,
  configMapData,
  type Container,
  containersOf,
  deploymentOf,
  hardeningViolations,
  isPlaceholderSubject,
  type Manifest,
  MIGRATE_CONFIG,
  MIGRATE_JOB,
  OWNER_LINK_ENTRY,
  parseManifests,
  parseParams,
  plainSecretViolations,
  type ServingStage,
  STAGE_SIGN_IN_POLICY,
  podTemplates,
  substitutePlaceholders,
  WEB_CONFIG,
  WEB_DEPLOYMENT,
} from './prod1-manifests.js';

export interface CommandResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type BackupInspection =
  | { readonly kind: 'found'; readonly name: string; readonly size: number; readonly sha256: string; readonly sidecar: string | undefined }
  | { readonly kind: 'missing'; readonly message: string };

export interface PreflightOptions {
  readonly params: string;
  readonly exampleParams: string;
  readonly backupPath: string | undefined;
  readonly maxBackupAgeMinutes: number;
  readonly context: string | undefined;
  readonly authStage?: ServingStage;
}

export interface PreflightDeps {
  readonly fetch: Fetch;
  readonly render: (overlay: string) => CommandResult;
  readonly listContract: (stage: ServingStage) => CommandResult;
  readonly secretKeys: (context: string, namespace: string, name: string) => CommandResult;
  readonly inspectBackup: (path: string) => Promise<BackupInspection>;
  readonly now: () => Date;
}

export const CUTOVER_OVERLAY = 'app-cutover';
export const BASELINE_OVERLAY = 'app';
export const OWN_ACCOUNTS_OVERLAY = 'app-own-accounts';
export const OWN_ACCOUNTS_STOPPED_OVERLAY = 'app-own-accounts-stopped';
const MIGRATE_OWN_ACCOUNTS_OVERLAY = 'migrate-own-accounts';
const MIGRATE_CUTOVER_OVERLAY = 'migrate-cutover';
const MIGRATE_BASELINE_OVERLAY = 'migrate';

export const REQUIRED_SECRET_KEYS = {
  [`${APP_NAMESPACE}/${APP_ENV_SECRET}`]: ['BETTER_AUTH_SECRET', 'DATABASE_URL', 'TOGETHER_OIDC_CLIENT_SECRET', 'TOKEN_PEPPERS'],
  [`${APP_NAMESPACE}/taskoid-migrate-env`]: ['DATABASE_URL'],
} as const satisfies Record<string, readonly string[]>;

const TOGETHER_SECRET_KEY = 'TOGETHER_OIDC_CLIENT_SECRET';

const requiredSecretKeys = (stage: ServingStage): [string, string[]][] =>
  Object.entries(REQUIRED_SECRET_KEYS).map(([secret, keys]) => [secret, keys.filter((key) => stage === 'cutover' || key !== TOGETHER_SECRET_KEY)]);

const PROMOTE_VALUE = /^[A-Za-z0-9._:/@=,+-]+$/;
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const issuerProblem = (value: string): string | undefined => {
  if (!URL.canParse(value)) return 'is not a URL';
  const url = new URL(value);
  if (url.protocol !== 'https:') return `must use https, not ${url.protocol.slice(0, -1)}`;
  if (url.username !== '' || url.password !== '') return 'must not carry credentials';
  if (url.port !== '') return 'must use port 443, the only port web-egress opens';
  return undefined;
};

const CANONICAL_ADDRESS = 'must be one canonical IPv4 address other than 0.0.0.0, without a port or CIDR suffix (ops/k8s/README.md §6)';
const addressProblem = (value: string): string | undefined => (z.ipv4().safeParse(value).success && value !== '0.0.0.0' ? undefined : CANONICAL_ADDRESS);
const roleProblem = (value: string): string | undefined => (DATABASE_ROLE.test(value) ? undefined : 'is not a PostgreSQL role name of letters, digits, _ and -');

const certificateProblem = (value: string): string | undefined => {
  const pem = Buffer.from(value, 'base64').toString('utf8');
  try {
    return pem.startsWith('-----BEGIN CERTIFICATE-----') && new X509Certificate(pem).subject !== '' ? undefined : 'is not a PEM certificate in base64';
  } catch {
    return 'is not a PEM certificate in base64';
  }
};

const PARAM_RULES = {
  KUBE_API_ADDRESS: addressProblem,
  POD_CIDR: (value: string) => (z.cidrv4().safeParse(value).success && !value.endsWith('/0') ? undefined : 'is not an IPv4 subnet narrower than /0'),
  CLUSTER_ISSUER: (value: string) => (/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(value) ? undefined : 'is not the name of a ClusterIssuer'),
  DATABASE_HOST: (value: string) => (/^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(value) ? undefined : 'is not one lowercase DNS label'),
  DATABASE_ENDPOINT: (value: string) => (HOSTNAME.test(value) ? undefined : 'is not a lowercase DNS name'),
  DATABASE_ADDRESS: addressProblem,
  DATABASE_PORT: (value: string) => (/^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 65_535 ? undefined : 'is not a port number from 1 to 65535'),
  DATABASE_CA_BASE64: certificateProblem,
  DATABASE_APP_ROLE: roleProblem,
  DATABASE_BACKUP_ROLE: roleProblem,
  TASKOID_HOST: (value: string) => (HOSTNAME.test(value) ? undefined : 'is not a lowercase DNS name'),
  TOGETHER_ISSUER_URL: issuerProblem,
  TOGETHER_CLIENT_ID: (value: string) => (/^[\x21-\x7e]{1,255}$/.test(value) ? undefined : 'is not 1-255 visible ASCII characters'),
  OWNER_SUBJECT: (value: string) => {
    if (!/^[\x20-\x7e]{1,255}$/.test(value)) return 'is not 1-255 printable ASCII characters';
    return isPlaceholderSubject(value)
      ? 'looks like a placeholder; db:link-owner would pin it for good, read the real subject first (ops/k8s/README.md §12 step 11)'
      : undefined;
  },
  OWNER_USER_ID: (value: string) => (/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value) ? undefined : 'is not a Taskoid user id'),
  OWNER_WORKSPACE_ID: (value: string) => (/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/.test(value) ? undefined : 'is not a wsp_ public id'),
} as const satisfies Record<string, (value: string) => string | undefined>;

type ParamKey = keyof typeof PARAM_RULES;
const PARAM_KEYS = Object.keys(PARAM_RULES).filter((key): key is ParamKey => key in PARAM_RULES);
const TOGETHER_PARAMS = new Set<ParamKey>(['TOGETHER_ISSUER_URL', 'TOGETHER_CLIENT_ID', 'OWNER_SUBJECT', 'OWNER_USER_ID', 'OWNER_WORKSPACE_ID']);
const EXAMPLE_MAY_BE_REAL = new Set<ParamKey>(['DATABASE_PORT', 'POD_CIDR']);
const SHOWN_PARAMS = new Set<ParamKey>(['TASKOID_HOST', 'TOGETHER_ISSUER_URL']);

export const paramChecks = (params: ReadonlyMap<string, string>, example: ReadonlyMap<string, string>, stage: ServingStage = 'cutover'): Check[] =>
  PARAM_KEYS.filter((key) => stage === 'cutover' || !TOGETHER_PARAMS.has(key)).map((key) => {
    const name = `params.${key}`;
    const value = params.get(key);
    if (value === undefined || value === '') return fail(name, 'missing from the parameter file');
    if (!PROMOTE_VALUE.test(value)) return fail(name, 'holds a character promote.sh refuses');
    const problem = PARAM_RULES[key](value);
    if (problem !== undefined) return fail(name, problem);
    if (example.get(key) === value && !EXAMPLE_MAY_BE_REAL.has(key)) return fail(name, 'still holds the params.example.env value');
    if (key === 'DATABASE_BACKUP_ROLE' && value === params.get('DATABASE_APP_ROLE')) return fail(name, 'must differ from DATABASE_APP_ROLE: the backup role would receive write access');
    return ok(name, SHOWN_PARAMS.has(key) ? value : 'set, format accepted by the server');
  });

export const discoveryUrl = (issuer: string): string => {
  const url = new URL(issuer);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/.well-known/openid-configuration`;
  return url.toString();
};

const stringList = z.array(z.string()).optional();
const discoverySchema = z.looseObject({
  issuer: z.string(),
  jwks_uri: z.string().optional(),
  code_challenge_methods_supported: stringList,
  token_endpoint_auth_methods_supported: stringList,
  id_token_signing_alg_values_supported: stringList,
});

const ID_TOKEN_ALGORITHMS = ['RS256', 'PS256', 'ES256', 'EdDSA'];
const CLIENT_AUTH_METHODS = ['client_secret_basic', 'client_secret_post'];
const REQUIRED_ENDPOINTS = ['authorization_endpoint', 'token_endpoint', 'jwks_uri'];

export const providerContractProblems = (issuer: string, metadata: unknown): string[] => {
  const parsed = discoverySchema.safeParse(metadata);
  if (!parsed.success) return ['the discovery document is not an OpenID provider metadata object'];
  const server = parsed.data;
  const found: string[] = [];
  if (server.issuer !== issuer) found.push(`issuer ${server.issuer} differs from ${issuer}`);
  const endpoints = Object.entries(server).filter(([name]) => name.endsWith('_endpoint') || name === 'jwks_uri');
  for (const required of REQUIRED_ENDPOINTS) {
    if (!endpoints.some(([name]) => name === required)) found.push(`${required} is missing`);
  }
  const issuerOrigin = new URL(issuer).origin;
  for (const [name, value] of endpoints) {
    if (typeof value !== 'string' || !URL.canParse(value)) {
      found.push(`${name} is not a URL`);
      continue;
    }
    if (new URL(value).origin !== issuerOrigin) found.push(`${name} leaves the issuer origin`);
  }
  if (server.code_challenge_methods_supported?.includes('S256') !== true) found.push('PKCE S256 is not offered');
  const offered = server.token_endpoint_auth_methods_supported;
  if (offered !== undefined && !CLIENT_AUTH_METHODS.some((method) => offered.includes(method))) {
    found.push('neither client_secret_basic nor client_secret_post is offered');
  }
  if (!ID_TOKEN_ALGORITHMS.some((algorithm) => server.id_token_signing_alg_values_supported?.includes(algorithm) === true)) {
    found.push(`no ID token algorithm out of ${ID_TOKEN_ALGORITHMS.join(', ')} is offered`);
  }
  return found;
};

const PRIVATE_JWK_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k', 'oth'];
const jwksSchema = z.object({ keys: z.array(z.looseObject({ kty: z.string(), use: z.string().optional(), alg: z.string().optional() })) });

export const jwksProblems = (document: unknown): string[] => {
  const parsed = jwksSchema.safeParse(document);
  if (!parsed.success) return ['the JWKS is not a {"keys": [...]} document'];
  const found: string[] = [];
  parsed.data.keys.forEach((key, index) => {
    const leaked = PRIVATE_JWK_MEMBERS.filter((member) => member in key);
    if (leaked.length > 0) found.push(`key ${index} publishes private members ${leaked.join(', ')}`);
    if (key.alg !== undefined && (key.alg === 'none' || key.alg.startsWith('HS'))) found.push(`key ${index} uses ${key.alg}`);
  });
  const signing = parsed.data.keys.filter((key) => ['RSA', 'EC', 'OKP'].includes(key.kty) && (key.use === undefined || key.use === 'sig'));
  if (signing.length === 0) found.push('no RSA, EC or OKP signing key is published');
  return found;
};

const oidcChecks = async (issuer: string | undefined, fetchImpl: Fetch): Promise<Check[]> => {
  if (issuer === undefined) {
    return [skip('oidc.discovery', 'not attempted: TOGETHER_ISSUER_URL is not a valid https issuer'), skip('oidc.jwks', 'not attempted')];
  }
  const url = discoveryUrl(issuer);
  const discovery = await probe(fetchImpl, url, { headers: { accept: 'application/json' } });
  if (discovery.kind === 'error' || discovery.status !== 200) {
    return [fail('oidc.discovery', `${url}: ${describeProbe(discovery)}`), skip('oidc.jwks', 'not attempted')];
  }
  const metadata = parseJson(discovery.body);
  const contract = providerContractProblems(issuer, metadata);
  if (contract.length > 0) return [fail('oidc.discovery', contract.join('; ')), skip('oidc.jwks', 'not attempted')];
  const jwksUri = discoverySchema.parse(metadata).jwks_uri ?? '';
  const discoveryCheck = ok('oidc.discovery', `${url} meets the sign-in client's provider contract`);
  const jwks = await probe(fetchImpl, jwksUri, { headers: { accept: 'application/json' } });
  if (jwks.kind === 'error' || jwks.status !== 200) return [discoveryCheck, fail('oidc.jwks', `${jwksUri}: ${describeProbe(jwks)}`)];
  return [discoveryCheck, problems('oidc.jwks', jwksProblems(parseJson(jwks.body)), `${jwksUri} publishes public signing keys only`)];
};

type Rendered = { readonly kind: 'ok'; readonly text: string; readonly manifests: readonly Manifest[] } | { readonly kind: 'error'; readonly message: string };

export const renderOverlay = (render: PreflightDeps['render'], overlay: string, params: ReadonlyMap<string, string>): Rendered => {
  const result = render(overlay);
  if (result.status !== 0) return { kind: 'error', message: `kubectl kustomize overlays/prod-1/${overlay} failed: ${result.stderr.trim()}` };
  const text = substitutePlaceholders(result.stdout, params);
  const parsed = parseManifests(text);
  return parsed.kind === 'ok' ? { kind: 'ok', text, manifests: parsed.manifests } : parsed;
};

const TOGETHER_PREFIX = 'TOGETHER_OIDC_';
const togetherKeys = (data: Readonly<Record<string, string>>): string[] => Object.keys(data).filter((key) => key.startsWith(TOGETHER_PREFIX));

export const stageConfigProblems = (manifests: readonly Manifest[], params: ReadonlyMap<string, string>, stage: ServingStage): string[] => {
  const data = configMapData(manifests, WEB_CONFIG);
  if (data === undefined) return [`ConfigMap/${WEB_CONFIG} is missing`];
  const expected: Record<string, string | undefined> = {
    TASKOID_AUTH_MODE: 'better-auth',
    SIGN_IN_POLICY: STAGE_SIGN_IN_POLICY[stage],
    OAUTH_SERVER: 'on',
    SECURE_COOKIES: 'true',
    TENANT_CREATION: 'closed',
    APP_BASE_URL: `https://${params.get('TASKOID_HOST') ?? '<TASKOID_HOST>'}`,
    ...(stage === 'cutover' ? {
      TOGETHER_OIDC_ISSUER: params.get('TOGETHER_ISSUER_URL'),
      TOGETHER_OIDC_CLIENT_ID: params.get('TOGETHER_CLIENT_ID'),
      TOGETHER_OIDC_OWNER_SUBJECT: params.get('OWNER_SUBJECT'),
      TOGETHER_OIDC_OWNER_USER_ID: params.get('OWNER_USER_ID'),
      TOGETHER_OIDC_OWNER_WORKSPACE_ID: params.get('OWNER_WORKSPACE_ID'),
    } : { EMAIL_TRANSPORT: 'none' }),
  };
  return [
    ...Object.entries(expected)
      .filter(([key, value]) => data[key] !== value)
      .map(([key, value]) => `${key} is ${data[key] ?? 'unset'}, expected ${value ?? 'a parameter value'}`),
    ...(stage === 'own-accounts' ? togetherKeys(data).map((key) => `${key} is set, expected no Together sign-in`) : []),
  ];
};

export const webProblems = (manifests: readonly Manifest[], expectedStage: ServingStage): string[] => {
  const web = deploymentOf(manifests, WEB_DEPLOYMENT);
  if (web === undefined) return [`Deployment/${WEB_DEPLOYMENT} is missing`];
  const found: string[] = [];
  if (web.replicas < 1) found.push(`${WEB_DEPLOYMENT} runs ${web.replicas} replicas`);
  const stage = web.template.metadata?.annotations?.[AUTH_STAGE_ANNOTATION];
  if (stage !== expectedStage) found.push(`the pod template auth stage is ${stage ?? 'unset'}, not ${expectedStage}`);
  const app = web.template.spec.containers[0];
  const sources = (app?.envFrom ?? []).map((source) => source.configMapRef?.name ?? source.secretRef?.name);
  for (const required of [WEB_CONFIG, APP_ENV_SECRET]) {
    if (!sources.includes(required)) found.push(`${WEB_DEPLOYMENT} does not load ${required}`);
  }
  return found;
};

const STAGE_OVERLAY = { cutover: CUTOVER_OVERLAY, 'own-accounts': OWN_ACCOUNTS_OVERLAY } as const satisfies Record<ServingStage, string>;

const STAGE_SIGN_IN = {
  cutover: 'together-only, OAUTH_SERVER=on, secure cookies, closed tenant creation, owner wired from the parameters',
  'own-accounts': 'closed-registration, OAUTH_SERVER=on, secure cookies, closed tenant creation, no mail, no TOGETHER_OIDC_* key',
} as const satisfies Record<ServingStage, string>;

const manifestChecks = (rendered: Rendered, params: ReadonlyMap<string, string>, expectedStage: ServingStage): Check[] => {
  if (rendered.kind === 'error') return [fail('manifest.render', rendered.message)];
  const { manifests, text } = rendered;
  const stage = manifests.map(annotationsOf).find((annotations) => AUTH_STAGE_ANNOTATION in annotations)?.[AUTH_STAGE_ANNOTATION];
  return [
    ok('manifest.render', `overlays/prod-1/${STAGE_OVERLAY[expectedStage]} renders ${manifests.length} objects (auth stage ${stage ?? 'unset'})`),
    problems('manifest.sign-in', stageConfigProblems(manifests, params, expectedStage), STAGE_SIGN_IN[expectedStage]),
    text.includes('tailscale-single-owner')
      ? fail('manifest.tailscale', `the ${expectedStage} render mentions tailscale-single-owner`)
      : ok('manifest.tailscale', `no tailscale-single-owner anywhere in the ${expectedStage} render`),
    problems('manifest.plain-secrets', plainSecretViolations(manifests), 'no Secret object, no secret-named ConfigMap key or plain env value'),
    problems('manifest.web', webProblems(manifests, expectedStage), `${WEB_DEPLOYMENT} runs, annotated ${expectedStage}, loads ${WEB_CONFIG} and ${APP_ENV_SECRET}`),
    problems('manifest.hardening', podTemplates(manifests).flatMap(hardeningViolations), 'non-root, read-only root filesystem, no privilege escalation, all capabilities dropped'),
  ];
};

const migrateContainer = (manifests: readonly Manifest[]): Container | string => {
  const job = podTemplates(manifests).find(({ owner }) => owner === `Job/${MIGRATE_JOB}`);
  if (job === undefined) return `Job/${MIGRATE_JOB} is missing`;
  return containersOf(job.template)[0] ?? `Job/${MIGRATE_JOB} has no container`;
};

const runsOwnerLink = (command: readonly string[]): boolean => command.some((part) => part.includes(OWNER_LINK_ENTRY));

export const migrationOnlyProblems = (manifests: readonly Manifest[]): string[] => {
  const container = migrateContainer(manifests);
  if (typeof container === 'string') return [container];
  return runsOwnerLink(container.command) ? ['the baseline migrate Job runs db:link-owner'] : [];
};

export const ownerLinkProblems = (manifests: readonly Manifest[]): string[] => {
  const container = migrateContainer(manifests);
  if (typeof container === 'string') return [container];
  const found: string[] = [];
  if (!runsOwnerLink(container.command)) found.push('the cutover migrate Job does not run db:link-owner');
  if (!container.envFrom.some((source) => source.configMapRef?.name === MIGRATE_CONFIG)) found.push(`the migrate Job does not load ${MIGRATE_CONFIG}`);
  if (!container.envFrom.some((source) => source.secretRef?.name === 'taskoid-migrate-env')) found.push('the migrate Job does not load taskoid-migrate-env');
  const secret = container.env.find((variable) => variable.name === 'TOGETHER_OIDC_CLIENT_SECRET')?.valueFrom?.secretKeyRef;
  if (secret?.name !== APP_ENV_SECRET || secret.key !== 'TOGETHER_OIDC_CLIENT_SECRET') {
    found.push(`the migrate Job does not read TOGETHER_OIDC_CLIENT_SECRET from ${APP_ENV_SECRET}`);
  }
  return found;
};

const ownerLinkConfigProblems = (manifests: readonly Manifest[], params: ReadonlyMap<string, string>): string[] => {
  const data = configMapData(manifests, MIGRATE_CONFIG);
  if (data === undefined) return [`ConfigMap/${MIGRATE_CONFIG} is missing`];
  const subject = data['TOGETHER_OIDC_OWNER_SUBJECT'];
  const found: string[] = [];
  if (subject === undefined || subject !== params.get('OWNER_SUBJECT')) found.push('TOGETHER_OIDC_OWNER_SUBJECT does not match OWNER_SUBJECT');
  else if (isPlaceholderSubject(subject)) found.push('TOGETHER_OIDC_OWNER_SUBJECT is a placeholder');
  for (const [key, param] of [['TOGETHER_OIDC_OWNER_USER_ID', 'OWNER_USER_ID'], ['TOGETHER_OIDC_OWNER_WORKSPACE_ID', 'OWNER_WORKSPACE_ID']] as const) {
    if (data[key] !== params.get(param)) found.push(`${key} does not match ${param}`);
  }
  return found;
};

const ownerLinkChecks = (cutover: Rendered, baseline: Rendered, params: ReadonlyMap<string, string>): Check[] => [
  cutover.kind === 'error'
    ? fail('owner-link.migrate-job', cutover.message)
    : problems('owner-link.migrate-job', [...ownerLinkProblems(cutover.manifests), ...ownerLinkConfigProblems(cutover.manifests, params)],
      'the cutover migrate Job runs db:link-owner with the full TOGETHER_OIDC_* block and the real owner subject'),
  baseline.kind === 'error'
    ? fail('owner-link.baseline', baseline.message)
    : problems('owner-link.baseline', migrationOnlyProblems(baseline.manifests), 'the baseline migrate Job runs the migrations only'),
  skip('owner-link.callback', 'owner confirms: the Together client lists exactly the callback of ops/k8s/README.md §12 step 3'),
  skip('owner-link.enrolment', 'owner confirms: OWNER_SUBJECT is the subject Together issues for the owner account (§12 step 11)'),
];

const ownAccountsMigrationProblems = (manifests: readonly Manifest[]): string[] => {
  const container = migrateContainer(manifests);
  if (typeof container === 'string') return [container];
  const found = runsOwnerLink(container.command) ? ['the migrate Job runs db:link-owner'] : [];
  if (container.env.some((variable) => variable.name.startsWith(TOGETHER_PREFIX))) found.push('the migrate Job reads a TOGETHER_OIDC_* value');
  const data = configMapData(manifests, MIGRATE_CONFIG);
  if (data === undefined) return [...found, `ConfigMap/${MIGRATE_CONFIG} is missing`];
  return [...found, ...togetherKeys(data).map((key) => `${MIGRATE_CONFIG} sets ${key}`)];
};

const ownAccountsMigrationCheck = (rendered: Rendered): Check =>
  rendered.kind === 'error'
    ? fail('migrate.job', rendered.message)
    : problems('migrate.job', ownAccountsMigrationProblems(rendered.manifests), 'the migrate Job runs the migrations only and needs no Together value');

export const parseContract = (listing: string): Map<string, Set<string>> => {
  const contract = new Map<string, Set<string>>();
  for (const line of listing.split('\n')) {
    const [secret, key] = line.trim().split(/\s+/);
    if (secret === undefined || key === undefined || secret === '') continue;
    const keys = contract.get(secret) ?? new Set<string>();
    keys.add(key);
    contract.set(secret, keys);
  }
  return contract;
};

const missingKeys = (present: ReadonlySet<string>, stage: ServingStage): [string, string[]][] =>
  requiredSecretKeys(stage)
    .map(([secret, keys]): [string, string[]] => [secret, keys.filter((key) => !present.has(`${secret} ${key}`))])
    .filter(([, keys]) => keys.length > 0);

const contractCheck = (listing: CommandResult, stage: ServingStage): Check => {
  if (listing.status !== 0) return fail('secrets.contract', `create-secrets.sh --list failed: ${listing.stderr.trim()}`);
  const contract = parseContract(listing.stdout);
  const present = new Set([...contract].flatMap(([secret, keys]) => [...keys].map((key) => `${secret} ${key}`)));
  const missing = missingKeys(present, stage).map(([secret, keys]) => `${secret} lacks ${keys.join(', ')}`);
  return problems('secrets.contract', missing, stage === 'cutover'
    ? 'create-secrets.sh covers TOGETHER_OIDC_CLIENT_SECRET, TOKEN_PEPPERS, database and backup keys'
    : 'create-secrets.sh --own-accounts covers BETTER_AUTH_SECRET, TOKEN_PEPPERS and the database keys');
};

const clusterSecretChecks = (context: string | undefined, secretKeys: PreflightDeps['secretKeys'], stage: ServingStage): Check => {
  if (context === undefined) return skip('secrets.cluster', 'no --context: key names in the cluster not read');
  const present = new Set<string>();
  const unreadable: string[] = [];
  for (const secret of Object.keys(REQUIRED_SECRET_KEYS)) {
    const [namespace = '', name = ''] = secret.split('/');
    const result = secretKeys(context, namespace, name);
    if (result.status !== 0) {
      unreadable.push(`${secret} unreadable (${result.stderr.trim() || `exit ${result.status}`})`);
      continue;
    }
    for (const key of result.stdout.split('\n').filter((line) => line !== '')) present.add(`${secret} ${key}`);
  }
  const missing = missingKeys(present, stage)
    .filter(([secret]) => !unreadable.some((entry) => entry.startsWith(`${secret} `)))
    .map(([secret, keys]) => `${secret} lacks ${keys.join(', ')}`);
  return problems('secrets.cluster', [...unreadable, ...missing], `every required key exists in context ${context} (names only, values never read)`);
};

/** `<prefix>-<stamp>-<random>` from ops/backup/backup.sh, `<database>--<stamp>` from the operator's shared job (ops/k8s/README.md §7). */
const BACKUP_NAME = /^[A-Za-z0-9_-]+-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:-[A-Za-z0-9]+)?\.dump\.gpg$/;

export const backupProblems = (backup: BackupInspection, maxAgeMinutes: number, now: Date): string[] => {
  if (backup.kind === 'missing') return [backup.message];
  const match = BACKUP_NAME.exec(backup.name);
  if (match === null) return [`${backup.name} is not a backup artifact name`];
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const takenAt = Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 0, hour ?? 0, minute ?? 0, second ?? 0);
  const ageMinutes = (now.getTime() - takenAt) / 60_000;
  const found: string[] = [];
  if (ageMinutes < -5) found.push(`${backup.name} is dated in the future`);
  if (ageMinutes > maxAgeMinutes) found.push(`${backup.name} is ${Math.round(ageMinutes)} minutes old, the limit is ${maxAgeMinutes}`);
  if (backup.size === 0) found.push(`${backup.name} is empty`);
  if (backup.sidecar === undefined) found.push(`${backup.name}.sha256 is missing`);
  else if (backup.sidecar !== `${backup.sha256}  ${backup.name}\n`) found.push(`${backup.name}.sha256 does not match the artifact`);
  return found;
};

const backupCheck = async (options: PreflightOptions, deps: PreflightDeps): Promise<Check> => {
  if (options.backupPath === undefined && options.authStage === 'own-accounts') {
    return skip('backup.fresh', 'no --backup given: right for an empty start only, otherwise download the newest off-site artifact and its .sha256 first');
  }
  if (options.backupPath === undefined) return fail('backup.fresh', 'no --backup given: download the newest off-site artifact and its .sha256 first');
  const backup = await deps.inspectBackup(options.backupPath);
  const detail = backup.kind === 'found' ? `${backup.name} is younger than ${options.maxBackupAgeMinutes} minutes and matches its checksum` : '';
  return problems('backup.fresh', backupProblems(backup, options.maxBackupAgeMinutes, deps.now()), detail);
};

export const runPreflight = async (options: PreflightOptions, deps: PreflightDeps): Promise<Check[]> => {
  const { params, errors, duplicates } = parseParams(options.params);
  const fileCheck = problems('params.file', errors, 'every line is KEY=value');
  if (duplicates.length > 0) return [fileCheck];
  const example = parseParams(options.exampleParams).params;
  const stage = options.authStage ?? 'cutover';
  const paramResults = paramChecks(params, example, stage);
  const clusterAndBackup = async (): Promise<Check[]> => [
    contractCheck(deps.listContract(stage), stage),
    clusterSecretChecks(options.context, deps.secretKeys, stage),
    await backupCheck(options, deps),
  ];
  if (stage === 'own-accounts') {
    return [
      fileCheck,
      ...paramResults,
      ...manifestChecks(renderOverlay(deps.render, OWN_ACCOUNTS_OVERLAY, params), params, stage),
      ownAccountsMigrationCheck(renderOverlay(deps.render, MIGRATE_OWN_ACCOUNTS_OVERLAY, params)),
      ...(await clusterAndBackup()),
    ];
  }
  const issuerValid = paramResults.find((check) => check.name === 'params.TOGETHER_ISSUER_URL')?.status === 'ok';
  return [
    fileCheck,
    ...paramResults,
    ...(await oidcChecks(issuerValid ? params.get('TOGETHER_ISSUER_URL') : undefined, deps.fetch)),
    ...manifestChecks(renderOverlay(deps.render, CUTOVER_OVERLAY, params), params, stage),
    ...ownerLinkChecks(renderOverlay(deps.render, MIGRATE_CUTOVER_OVERLAY, params), renderOverlay(deps.render, MIGRATE_BASELINE_OVERLAY, params), params),
    ...(await clusterAndBackup()),
  ];
};
