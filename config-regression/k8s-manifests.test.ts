import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { configMapData, parseManifests, parseParams } from '../scripts/prod1-manifests.js';
import { BASELINE_OVERLAY, CUTOVER_OVERLAY, migrationOnlyProblems, OWN_ACCOUNTS_OVERLAY, OWN_ACCOUNTS_STOPPED_OVERLAY, ownerLinkProblems, renderOverlay, stageConfigProblems, webProblems } from '../scripts/prod1-preflight.js';
import { stageDifferences, stageProblems } from '../scripts/prod1-rollback-drill.js';
import { parseEnv } from '../server/app/env.js';
import { serverEnvSchema } from '../server/core/config.js';

const require = createRequire(import.meta.url);
const requireFromKnip = createRequire(require.resolve('knip'));
const yaml = z.object({
  parseAllDocuments: z.custom<(source: string) => { errors: unknown[]; toJS: () => unknown }[]>((value) => typeof value === 'function'),
}).parse(requireFromKnip('yaml'));

const repoRoot = resolve(import.meta.dirname, '..');
const k8sRoot = join(repoRoot, 'ops/k8s');
const rel = (path: string): string => relative(repoRoot, path);

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });

const allFiles = walk(k8sRoot);
const yamlFiles = allFiles.filter((file) => file.endsWith('.yaml'));
const shellFiles = allFiles.filter((file) => file.endsWith('.sh'));

const parseYaml = (source: string): unknown[] =>
  yaml.parseAllDocuments(source).map((document) => {
    if (document.errors.length > 0) throw new Error(String(document.errors[0]));
    return document.toJS();
  });

const labelsSchema = z.record(z.string(), z.string()).default({});
const objectSchema = z.looseObject({
  apiVersion: z.string(),
  kind: z.string(),
  metadata: z.looseObject({ name: z.string(), namespace: z.string().optional(), labels: labelsSchema, annotations: labelsSchema }),
});
type KubeObject = z.infer<typeof objectSchema>;

const kustomizationSchema = z.looseObject({
  apiVersion: z.literal('kustomize.config.k8s.io/v1beta1'),
  kind: z.literal('Kustomization'),
  namespace: z.string().optional(),
  resources: z.array(z.string()).default([]),
  configMapGenerator: z.array(z.object({ name: z.string(), files: z.array(z.string()) })).default([]),
  patches: z.array(z.looseObject({ path: z.string() })).default([]),
});

const containerSchema = z.looseObject({
  name: z.string(),
  image: z.string(),
  restartPolicy: z.string().optional(),
  command: z.array(z.string()).default([]),
  args: z.array(z.string()).default([]),
  env: z.array(z.looseObject({
    name: z.string(),
    value: z.string().optional(),
    valueFrom: z.looseObject({
      secretKeyRef: z.object({ name: z.string(), key: z.string() }).optional(),
      configMapKeyRef: z.object({ name: z.string(), key: z.string() }).optional(),
    }).optional(),
  })).default([]),
  envFrom: z.array(z.looseObject({ secretRef: z.object({ name: z.string() }).optional(), configMapRef: z.object({ name: z.string() }).optional() })).default([]),
  ports: z.array(z.looseObject({ hostPort: z.number().optional() })).default([]),
  resources: z.looseObject({
    requests: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
    limits: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  }).default({ requests: {}, limits: {} }),
  securityContext: z.looseObject({
    privileged: z.boolean().optional(),
    allowPrivilegeEscalation: z.boolean().optional(),
    readOnlyRootFilesystem: z.boolean().optional(),
    runAsUser: z.number().optional(),
    capabilities: z.looseObject({ drop: z.array(z.string()).default([]), add: z.array(z.string()).default([]) }).default({ drop: [], add: [] }),
  }).default({ capabilities: { drop: [], add: [] } }),
  volumeMounts: z.array(z.looseObject({ name: z.string() })).default([]),
  startupProbe: z.unknown().optional(),
  readinessProbe: z.unknown().optional(),
  livenessProbe: z.unknown().optional(),
});
type Container = z.infer<typeof containerSchema>;

const podTemplateSchema = z.looseObject({
  metadata: z.looseObject({ labels: labelsSchema, annotations: labelsSchema }).default({ labels: {}, annotations: {} }),
  spec: z.looseObject({
    automountServiceAccountToken: z.boolean().optional(),
    enableServiceLinks: z.boolean().optional(),
    hostNetwork: z.boolean().optional(),
    hostPID: z.boolean().optional(),
    hostIPC: z.boolean().optional(),
    imagePullSecrets: z.array(z.object({ name: z.string() })).default([]),
    securityContext: z.looseObject({
      runAsNonRoot: z.boolean().optional(),
      runAsUser: z.number().optional(),
      seccompProfile: z.looseObject({ type: z.string() }).optional(),
    }).default({}),
    initContainers: z.array(containerSchema).default([]),
    containers: z.array(containerSchema).min(1),
    volumes: z.array(z.looseObject({
      name: z.string(),
      hostPath: z.unknown().optional(),
      secret: z.looseObject({ secretName: z.string(), defaultMode: z.number().optional(), items: z.array(z.object({ key: z.string(), path: z.string() })).default([]) }).optional(),
      configMap: z.looseObject({ name: z.string() }).optional(),
      persistentVolumeClaim: z.object({ claimName: z.string() }).optional(),
      projected: z.looseObject({
        sources: z.array(z.looseObject({
          serviceAccountToken: z.unknown().optional(),
          secret: z.looseObject({ name: z.string() }).optional(),
          configMap: z.looseObject({ name: z.string() }).optional(),
        })),
      }).optional(),
    })).default([]),
  }),
});
type PodTemplate = z.infer<typeof podTemplateSchema>;

const workloadSchema = z.looseObject({
  spec: z.looseObject({
    template: podTemplateSchema,
    volumeClaimTemplates: z.array(z.looseObject({ spec: z.looseObject({ resources: z.object({ requests: z.object({ storage: z.string() }) }) }) })).default([]),
  }),
});
const cronJobSchema = z.looseObject({
  spec: z.looseObject({
    schedule: z.string(),
    timeZone: z.string().optional(),
    concurrencyPolicy: z.string().optional(),
    jobTemplate: z.looseObject({
      spec: z.looseObject({ backoffLimit: z.number().optional(), activeDeadlineSeconds: z.number().optional(), template: podTemplateSchema }),
    }),
  }),
});

const peerSchema = z.looseObject({
  ipBlock: z.object({ cidr: z.string(), except: z.array(z.string()).default([]) }).optional(),
  podSelector: z.unknown().optional(),
  namespaceSelector: z.unknown().optional(),
});
const policyPorts = z.array(z.strictObject({ protocol: z.string(), port: z.union([z.number(), z.literal('<DATABASE_PORT>')]) })).default([]);
const networkPolicySchema = z.looseObject({
  spec: z.looseObject({
    podSelector: z.looseObject({ matchLabels: labelsSchema }),
    policyTypes: z.array(z.string()),
    ingress: z.array(z.looseObject({ from: z.array(peerSchema).default([]), ports: policyPorts })).optional(),
    egress: z.array(z.looseObject({ to: z.array(peerSchema).default([]), ports: policyPorts })).optional(),
  }),
});

const roleSchema = z.looseObject({
  rules: z.array(z.object({
    apiGroups: z.array(z.string()),
    resources: z.array(z.string()),
    resourceNames: z.array(z.string()).optional(),
    verbs: z.array(z.string()),
  })),
});

interface Manifest {
  file: string;
  namespace: string | undefined;
  object: KubeObject;
  raw: unknown;
}

const toManifests = (documents: unknown[], file: string, fallbackNamespace: string | undefined): Manifest[] =>
  documents.map((raw) => {
    const object = objectSchema.parse(raw);
    return { file, namespace: object.metadata.namespace ?? fallbackNamespace, object, raw };
  });

const readKustomization = (dir: string): z.infer<typeof kustomizationSchema> =>
  kustomizationSchema.parse(parseYaml(readFileSync(join(dir, 'kustomization.yaml'), 'utf8'))[0]);

const PARTS = ['data', 'managed-data', 'migrate', 'app', 'tailnet', 'drill'] as const;
const PROD_PARTS = ['managed-data', 'migrate', 'app', 'tailnet'] as const;
const REHEARSAL_PARTS = ['data', 'migrate', 'app', 'tailnet'] as const;
type Part = (typeof PARTS)[number];

const baseManifests = (part: Part): Manifest[] => {
  const dir = join(k8sRoot, 'base', part);
  const kustomization = readKustomization(dir);
  const fromFiles = kustomization.resources.flatMap((resource) =>
    toManifests(parseYaml(readFileSync(join(dir, resource), 'utf8')), rel(join(dir, resource)), kustomization.namespace));
  const generated = kustomization.configMapGenerator.map(({ name }): Manifest => {
    const raw = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name } };
    return { file: rel(join(dir, 'kustomization.yaml')), namespace: kustomization.namespace, object: objectSchema.parse(raw), raw };
  });
  return [...fromFiles, ...generated];
};

const bootstrapFile = (name: string): Manifest[] => {
  const file = join(k8sRoot, 'bootstrap/prod-1', name);
  return toManifests(parseYaml(readFileSync(file, 'utf8')), rel(file), undefined);
};

const manifestsByPart = new Map<Part, Manifest[]>(PARTS.map((part) => [part, baseManifests(part)]));
const partManifests = (part: Part): Manifest[] => manifestsByPart.get(part) ?? [];
const sourceManifests: Manifest[] = PARTS.flatMap(partManifests);
const prodManifests: Manifest[] = PROD_PARTS.flatMap(partManifests);
const stage1 = bootstrapFile('stage-1-namespaces.yaml');
const stage2 = bootstrapFile('stage-2-rbac-network.yaml');
const stage3 = bootstrapFile('stage-3-gitops.yaml');

const bootstrapInventory = (manifests: Manifest[]): string[] => manifests.map(({ object }) => {
  expect(object['items'], `${object.kind}/${object.metadata.name}`).toBeUndefined();
  return `${object.apiVersion} ${object.kind} ${object.metadata.namespace ?? '-'}/${object.metadata.name}`;
}).sort();

interface Pod {
  owner: string;
  kind: string;
  namespace: string | undefined;
  template: PodTemplate;
}

const podsOf = (manifests: Manifest[]): Pod[] =>
  manifests.flatMap(({ object, namespace, raw }): Pod[] => {
    const owner = `${object.kind}/${object.metadata.name}`;
    if (object.kind === 'CronJob') {
      return [{ owner, kind: object.kind, namespace, template: cronJobSchema.parse(raw).spec.jobTemplate.spec.template }];
    }
    if (['Deployment', 'StatefulSet', 'Job', 'DaemonSet'].includes(object.kind)) {
      return [{ owner, kind: object.kind, namespace, template: workloadSchema.parse(raw).spec.template }];
    }
    if (object.kind === 'Pod') return [{ owner, kind: object.kind, namespace, template: podTemplateSchema.parse(raw) }];
    return [];
  });

const containersOf = (pod: Pod): Container[] => [...pod.template.spec.initContainers, ...pod.template.spec.containers];

const IMAGE = /^[a-z0-9][a-z0-9./-]*@sha256:(?:<[A-Z0-9_]+>|[0-9a-f]{64})$/;
const QUANTITIES = ['cpu', 'memory', 'ephemeral-storage'];
const SERVICE_ACCOUNT_TOKEN_USERS = new Map([['Deployment/taskoid-tailnet', 'tailscaled']]);
const PROBE_EXEMPT = new Set(['Deployment/taskoid-tailnet/tailscaled']);

const podViolations = (pod: Pod): string[] => {
  const { spec } = pod.template;
  const found: string[] = [];
  const fail = (message: string): void => {
    found.push(`${pod.owner}: ${message}`);
  };
  if (spec.automountServiceAccountToken !== false) fail('automountServiceAccountToken is not false');
  if (spec.enableServiceLinks !== false) fail('enableServiceLinks is not false');
  if (spec.hostNetwork === true || spec.hostPID === true || spec.hostIPC === true) fail('uses a host namespace');
  if (spec.securityContext.runAsNonRoot !== true) fail('runAsNonRoot is not true');
  if (spec.securityContext.runAsUser === 0) fail('runs as uid 0');
  if (spec.securityContext.seccompProfile?.type !== 'RuntimeDefault') fail('seccompProfile is not RuntimeDefault');
  for (const volume of spec.volumes) {
    if (volume.hostPath !== undefined) fail(`volume ${volume.name} is a hostPath`);
    if (volume.secret !== undefined && ![256, 288].includes(volume.secret.defaultMode ?? 420)) fail(`secret volume ${volume.name} is readable beyond owner and group`);
    if (volume.projected?.sources.some((source) => source.serviceAccountToken !== undefined) === true) {
      const allowed = SERVICE_ACCOUNT_TOKEN_USERS.get(pod.owner);
      const users = containersOf(pod).filter((container) => container.volumeMounts.some((mount) => mount.name === volume.name)).map((container) => container.name);
      if (allowed === undefined || users.some((user) => user !== allowed)) fail(`volume ${volume.name} projects an API token to ${users.join(', ')}`);
    }
  }
  for (const container of containersOf(pod)) {
    const at = (message: string): void => {
      fail(`container ${container.name} ${message}`);
    };
    if (!IMAGE.test(container.image)) at(`image ${container.image} is not pinned by digest`);
    for (const quantity of QUANTITIES) {
      if (container.resources.requests[quantity] === undefined) at(`has no ${quantity} request`);
      if (container.resources.limits[quantity] === undefined) at(`has no ${quantity} limit`);
    }
    const context = container.securityContext;
    if (context.privileged === true) at('is privileged');
    if (context.allowPrivilegeEscalation !== false) at('allows privilege escalation');
    if (context.readOnlyRootFilesystem !== true) at('has a writable root filesystem');
    if (context.runAsUser === 0) at('runs as uid 0');
    if (!context.capabilities.drop.includes('ALL')) at('does not drop ALL capabilities');
    if (context.capabilities.add.length > 0) at('adds capabilities');
    if (container.ports.some((port) => port.hostPort !== undefined)) at('binds a host port');
  }
  return found;
};

const probeViolations = (pod: Pod): string[] => {
  const found: string[] = [];
  const longRunning = pod.kind === 'Deployment' || pod.kind === 'StatefulSet' || pod.kind === 'DaemonSet';
  for (const container of pod.template.spec.containers) {
    if (!longRunning || PROBE_EXEMPT.has(`${pod.owner}/${container.name}`)) continue;
    for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe'] as const) {
      if (container[probe] === undefined) found.push(`${pod.owner}: container ${container.name} has no ${probe}`);
    }
  }
  for (const container of pod.template.spec.initContainers) {
    if (container.restartPolicy === 'Always' && container.startupProbe === undefined) found.push(`${pod.owner}: sidecar ${container.name} has no startupProbe`);
  }
  return found;
};

const SECRET_NAME = /SECRET|PASSWORD|PASSPHRASE|TOKEN|AUTHKEY|ACCESS_KEY|PEPPER|DSN|DATABASE_URL|ENCRYPTION_KEY|OAUTH_KEYS/;
const PLAIN_VALUE_ALLOWED = new Set(['TS_KUBE_SECRET']);
const PASSWORDLESS_LOOPBACK_URL = /^postgres:\/\/[a-z_]+@127\.0\.0\.1:5432\/[a-z_]+$/;

const plainSecretViolations = (manifests: Manifest[]): string[] => {
  const found: string[] = [];
  for (const pod of podsOf(manifests)) {
    for (const container of containersOf(pod)) {
      for (const variable of container.env) {
        if (variable.value === undefined || !SECRET_NAME.test(variable.name) || variable.name.endsWith('_FILE') || PLAIN_VALUE_ALLOWED.has(variable.name)) continue;
        if (variable.name === 'DATABASE_URL' && PASSWORDLESS_LOOPBACK_URL.test(variable.value)) continue;
        if (variable.name === 'TS_AUTHKEY' && variable.value === 'file:/tailscale-auth/TS_AUTHKEY'
          && container.volumeMounts.some((mount) => mount.name === 'tailscale-auth' && mount['mountPath'] === '/tailscale-auth' && mount['readOnly'] === true)
          && pod.template.spec.volumes.some((volume) => volume.name === 'tailscale-auth' && volume.secret?.secretName === 'taskoid-tailscale-auth')) continue;
        found.push(`${pod.owner}: container ${container.name} sets ${variable.name} as a plain value`);
      }
    }
  }
  for (const { object, raw } of manifests) {
    if (object.kind === 'Secret') found.push(`Secret/${object.metadata.name} is a Secret object`);
    if (object.kind !== 'ConfigMap') continue;
    const { data } = z.looseObject({ data: z.record(z.string(), z.string()).default({}) }).parse(raw);
    for (const key of Object.keys(data)) {
      if (SECRET_NAME.test(key)) found.push(`ConfigMap/${object.metadata.name} holds the secret-looking key ${key}`);
    }
  }
  return found;
};

const CREDENTIAL_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"$<]+:[^\s/@'"$<{]+@/i,
  /\btskey-[a-z]+-[A-Za-z0-9]{6,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/,
  /\bops_[A-Za-z0-9]{40,}/,
];
const credentialHits = (text: string): string[] =>
  CREDENTIAL_PATTERNS.filter((pattern) => pattern.test(text)).map((pattern) => pattern.source);

const which = (name: string): string => spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
const kustomizationDirs = yamlFiles.filter((file) => file.endsWith('/kustomization.yaml')).map((file) => dirname(file));
const render = (dir: string): { status: number | null; stdout: string; stderr: string } =>
  spawnSync('sh', ['-c', 'kubectl kustomize --load-restrictor LoadRestrictionsNone "$1"', 'sh', dir], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

const structuralViolations = (): string[] => {
  const found: string[] = [];
  const referenced = new Set<string>();
  for (const dir of kustomizationDirs) {
    const kustomization = readKustomization(dir);
    const generatorSources = kustomization.configMapGenerator.flatMap(({ files }) => files.map((entry) => entry.slice(entry.indexOf('=') + 1)));
    for (const target of [...kustomization.resources, ...generatorSources, ...kustomization.patches.map((patch) => patch.path)]) {
      const path = resolve(dir, target);
      referenced.add(path);
      const present = existsSync(path) && (!kustomization.resources.includes(target) || path.endsWith('.yaml') || existsSync(join(path, 'kustomization.yaml')));
      if (!present) found.push(`${rel(dir)}: ${target} does not resolve`);
    }
  }
  for (const file of allFiles) {
    const inBase = file.startsWith(join(k8sRoot, 'base'));
    const inOverlay = file.startsWith(join(k8sRoot, 'overlays')) && file.endsWith('.yaml');
    if ((inBase || inOverlay) && !file.endsWith('/kustomization.yaml') && !referenced.has(file)) found.push(`${rel(file)} is not referenced by any kustomization`);
  }
  for (const part of ['data', 'migrate', 'app', 'tailnet']) {
    if (!existsSync(join(k8sRoot, 'overlays/prod-1', part, 'kustomization.yaml'))) found.push(`overlays/prod-1/${part} is missing`);
  }
  return found;
};

const gibibytes = (quantity: string): number => {
  const match = /^(\d+)(Gi|Mi)$/.exec(quantity);
  if (match === null) throw new Error(`unexpected storage quantity ${quantity}`);
  return match[2] === 'Gi' ? Number(match[1]) : Number(match[1]) / 1024;
};

const cronJob = (part: Part, name: string): z.infer<typeof cronJobSchema>['spec'] => {
  const manifest = partManifests(part).find(({ object }) => object.kind === 'CronJob' && object.metadata.name === name);
  if (manifest === undefined) throw new Error(`CronJob/${name} is missing from base/${part}`);
  return cronJobSchema.parse(manifest.raw).spec;
};

const envOf = (container: Container | undefined): Record<string, string | undefined> =>
  Object.fromEntries((container?.env ?? []).map((variable) => [variable.name, variable.value]));

const fluxSchema = z.looseObject({
  spec: z.looseObject({
    suspend: z.boolean().optional(),
    prune: z.boolean().optional(),
    wait: z.boolean().optional(),
    healthChecks: z.array(z.object({ apiVersion: z.string(), kind: z.string(), name: z.string(), namespace: z.string() })).optional(),
    force: z.boolean().optional(),
    path: z.string(),
    targetNamespace: z.string(),
    serviceAccountName: z.string(),
    sourceRef: z.object({ kind: z.string(), name: z.string() }),
    dependsOn: z.array(z.object({ name: z.string() })).default([]),
  }),
});
const fluxKustomizations = stage3.filter(({ object }) => object.kind === 'Kustomization')
  .map(({ object, raw }) => ({ name: object.metadata.name, namespace: object.metadata.namespace, spec: fluxSchema.parse(raw).spec }));

const PARTS_BY_PROMOTED_DIRECTORY: Record<string, readonly Part[]> = { data: ['managed-data'], migrate: ['migrate'], app: ['app', 'tailnet'] };

interface FluxStage {
  name: string;
  namespace: string;
  dependsOn: string[];
  manifests: Manifest[];
}

const fluxStages: FluxStage[] = fluxKustomizations.map(({ name, spec }) => ({
  name,
  namespace: spec.targetNamespace,
  dependsOn: spec.dependsOn.map((dependency) => dependency.name),
  manifests: (PARTS_BY_PROMOTED_DIRECTORY[spec.path.split('/').at(-1) ?? ''] ?? []).flatMap(partManifests),
}));

const configReferencesOf = (pod: Pod, namespace: string): string[] => {
  const secret = (name: string | undefined): string[] => (name === undefined ? [] : [`Secret ${namespace}/${name}`]);
  const configMap = (name: string | undefined): string[] => (name === undefined ? [] : [`ConfigMap ${namespace}/${name}`]);
  const { spec } = pod.template;
  return [
    ...spec.imagePullSecrets.flatMap((pull) => secret(pull.name)),
    ...spec.volumes.flatMap((volume) => [
      ...secret(volume.secret?.secretName),
      ...configMap(volume.configMap?.name),
      ...(volume.projected?.sources ?? []).flatMap((source) => [...secret(source.secret?.name), ...configMap(source.configMap?.name)]),
    ]),
    ...containersOf(pod).flatMap((container) => [
      ...container.envFrom.flatMap((source) => [...secret(source.secretRef?.name), ...configMap(source.configMapRef?.name)]),
      ...container.env.flatMap((variable) => [
        ...secret(variable.valueFrom?.secretKeyRef?.name),
        ...configMap(variable.valueFrom?.configMapKeyRef?.name),
        ...(variable.name === 'TS_KUBE_SECRET' ? secret(variable.value) : []),
      ]),
    ]),
  ];
};

const stageOrderViolations = (stages: FluxStage[], provisionedOutOfBand: ReadonlySet<string>): string[] => {
  const byName = new Map(stages.map((stage) => [stage.name, stage]));
  const upstreamOf = (name: string, seen: Set<string> = new Set()): Set<string> => {
    for (const dependency of byName.get(name)?.dependsOn ?? []) {
      if (seen.has(dependency)) continue;
      seen.add(dependency);
      upstreamOf(dependency, seen);
    }
    return seen;
  };
  const appliers = new Map<string, string[]>();
  for (const stage of stages) {
    for (const { object } of stage.manifests) {
      if (object.kind !== 'ConfigMap' && object.kind !== 'Secret') continue;
      const id = `${object.kind} ${stage.namespace}/${object.metadata.name}`;
      appliers.set(id, [...(appliers.get(id) ?? []), stage.name]);
    }
  }
  const found = [...appliers].filter(([, names]) => names.length > 1).map(([id, names]) => `${id} is applied by ${names.join(' and ')}`);
  for (const stage of stages) {
    const available = new Set([stage.name, ...upstreamOf(stage.name)]);
    for (const pod of podsOf(stage.manifests)) {
      for (const reference of new Set(configReferencesOf(pod, stage.namespace))) {
        const applier = appliers.get(reference)?.[0];
        if (applier === undefined) {
          if (!provisionedOutOfBand.has(reference)) found.push(`${stage.name} ${pod.owner} reads ${reference}, which nothing provisions`);
        } else if (!available.has(applier)) {
          found.push(`${stage.name} ${pod.owner} reads ${reference}, which only ${applier} applies and ${stage.name} does not depend on it`);
        }
      }
    }
  }
  return found;
};

const provisionedOutsideFlux = (): Set<string> => {
  const listed = spawnSync('sh', [join(k8sRoot, 'scripts/create-secrets.sh'), '--list', '--with-tailnet'], { encoding: 'utf8' });
  if (listed.status !== 0) throw new Error(listed.stderr);
  return new Set([
    ...listed.stdout.trim().split('\n').map((line) => `Secret ${line.split(' ')[0] ?? ''}`),
    'Secret taskoid/taskoid-tailscale-state',
    ...fluxStages.map((stage) => `ConfigMap ${stage.namespace}/kube-root-ca.crt`),
  ]);
};

const WEB_CONFIG_KEYS = [
  'APP_BASE_DOMAIN', 'APP_BASE_URL', 'AUTH_TRUSTED_PROXIES', 'DATABASE_MIGRATIONS_SCHEMA', 'DB_DRIVER', 'DOMAIN_PROVISIONER', 'EMAIL_TRANSPORT', 'OAUTH_SERVER', 'PORT', 'ROLE', 'SECURE_COOKIES',
  'SESSION_COOKIE_SCOPE', 'SIGN_IN_POLICY', 'TASKOID_AUTH_MODE', 'TENANT_CREATION', 'TOGETHER_OIDC_CLIENT_ID', 'TOGETHER_OIDC_ISSUER',
  'TOGETHER_OIDC_OWNER_SUBJECT', 'TOGETHER_OIDC_OWNER_USER_ID', 'TOGETHER_OIDC_OWNER_WORKSPACE_ID', 'TOGETHER_OIDC_REQUIRED_CLAIMS',
  'TOKEN_ENV', 'TOKEN_MAX_DAYS',
];
const SERVER_ENV_KEYS = new Set(Object.keys(serverEnvSchema.shape));
const exampleParams = parseParams(readFileSync(join(k8sRoot, 'overlays/prod-1/params.example.env'), 'utf8')).params;
const renderProd1 = (overlay: string): { status: number; stdout: string; stderr: string } => {
  const result = render(join(k8sRoot, 'overlays/prod-1', overlay));
  return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
};

const KUBE_API_CIDR = '<KUBE_API_ADDRESS>/32';
const DATABASE_CIDR = '<DATABASE_ADDRESS>/32';
const egressOf = (pod: Pod, policies: readonly z.infer<typeof networkPolicySchema>['spec'][]): string[] => {
  const labels = pod.template.metadata.labels;
  const selected = policies.filter((policy) => Object.entries(policy.podSelector.matchLabels).every(([key, value]) => labels[key] === value));
  return [...new Set(selected.flatMap((policy) => (policy.egress ?? []).flatMap((rule) =>
    rule.to.flatMap((peer) => rule.ports.map((port) => `${peer.ipBlock === undefined ? 'cluster' : peer.ipBlock.cidr === KUBE_API_CIDR ? 'kube-api' : peer.ipBlock.cidr === DATABASE_CIDR ? 'database' : 'public'} ${port.protocol}/${port.port}`)))))].sort();
};

describe('ops/k8s manifests', () => {
  it('gives a fresh tailnet listener its registration key through a mounted file', () => {
    const manifest = parseYaml(readFileSync(join(k8sRoot, 'base/tailnet/deployment.yaml'), 'utf8'))[0];
    const spec = workloadSchema.parse(manifest).spec.template.spec;
    const sidecar = spec.containers.find((container) => container.name === 'tailscaled');
    expect(sidecar?.env.find((entry) => entry.name === 'TS_AUTHKEY')).toEqual({ name: 'TS_AUTHKEY', value: 'file:/tailscale-auth/TS_AUTHKEY' });
    expect(sidecar?.volumeMounts).toContainEqual({ name: 'tailscale-auth', mountPath: '/tailscale-auth', readOnly: true });
    expect(spec.volumes).toContainEqual({ name: 'tailscale-auth', secret: { secretName: 'taskoid-tailscale-auth', defaultMode: 288, items: [{ key: 'TS_AUTHKEY', path: 'TS_AUTHKEY' }] } });
  });

  it('parses every YAML file into named objects', () => {
    expect(yamlFiles.length).toBeGreaterThan(25);
    for (const file of yamlFiles) {
      const documents = parseYaml(readFileSync(file, 'utf8'));
      expect(documents.length, rel(file)).toBeGreaterThan(0);
      if (file.endsWith('/kustomization.yaml')) expect(() => kustomizationSchema.parse(documents[0]), rel(file)).not.toThrow();
      else if (Array.isArray(documents[0])) expect(readKustomization(dirname(file)).patches.map((patch) => patch.path), rel(file)).toContain(relative(dirname(file), file));
      else expect(() => toManifests(documents, rel(file), undefined), rel(file)).not.toThrow();
    }
  });

  it('resolves every kustomization entry and leaves no manifest unreferenced', () => {
    expect(structuralViolations()).toEqual([]);
  });

  it('builds every kustomization with kubectl when it is installed and keeps the invariants in the rendered output', () => {
    if (which('kubectl') === '') {
      expect(structuralViolations()).toEqual([]);
      return;
    }
    for (const dir of kustomizationDirs) {
      const result = render(dir);
      expect(result.status, `${rel(dir)}: ${result.stderr}`).toBe(0);
      const rendered = toManifests(parseYaml(result.stdout), rel(dir), undefined);
      expect(rendered.length, rel(dir)).toBeGreaterThan(0);
      expect([...podsOf(rendered).flatMap(podViolations), ...podsOf(rendered).flatMap(probeViolations), ...plainSecretViolations(rendered)], rel(dir)).toEqual([]);
      expect(credentialHits(result.stdout), rel(dir)).toEqual([]);
      if (dir.includes('/overlays/')) {
        const environment = dir.includes('/overlays/prod-1/') ? 'prod-1' : 'test-1';
        expect(rendered.filter(({ object }) => object.metadata.labels['taskoid/environment'] !== environment).map(({ object }) => object.metadata.name), rel(dir)).toEqual([]);
        expect(rendered.filter(({ namespace }) => namespace === undefined).map(({ object }) => object.metadata.name), rel(dir)).toEqual([]);
      }
    }
  }, 120_000);

  it('hardens every pod and container', () => {
    const pods = podsOf(sourceManifests);
    expect(pods.map((pod) => pod.owner).sort()).toEqual([
      'CronJob/taskoid-postgres-backup',
      'CronJob/taskoid-restore-verify',
      'Deployment/taskoid-tailnet',
      'Deployment/taskoid-web',
      'Job/taskoid-migrate',
      'StatefulSet/taskoid-postgres',
    ]);
    expect(pods.flatMap(podViolations)).toEqual([]);
  });

  it('flags a pod that drops one of the hardening fields', () => {
    const [web] = podsOf(partManifests('app'));
    if (web === undefined) throw new Error('base/app has no pod');
    const [app] = web.template.spec.containers;
    if (app === undefined) throw new Error('the web pod has no container');
    const weakened: Pod = {
      ...web,
      template: {
        ...web.template,
        spec: {
          ...web.template.spec,
          automountServiceAccountToken: true,
          hostNetwork: true,
          securityContext: {},
          volumes: [{ name: 'host', hostPath: { path: '/' } }],
          containers: [{
            ...app,
            image: 'ghcr.io/coderoadpl/taskoid:latest',
            resources: { requests: {}, limits: {} },
            securityContext: { privileged: true, capabilities: { drop: [], add: ['NET_ADMIN'] } },
            ports: [{ hostPort: 80 }],
          }],
        },
      },
    };
    const violations = podViolations(weakened).join('\n');
    for (const expected of [
      'automountServiceAccountToken is not false', 'uses a host namespace', 'runAsNonRoot is not true', 'seccompProfile is not RuntimeDefault',
      'is a hostPath', 'is not pinned by digest', 'has no memory limit', 'has no cpu request', 'is privileged', 'allows privilege escalation',
      'has a writable root filesystem', 'does not drop ALL capabilities', 'adds capabilities', 'binds a host port',
    ]) expect(violations).toContain(expected);
  });

  it('gives every long-running container startup, readiness and liveness probes', () => {
    expect(podsOf(sourceManifests).flatMap(probeViolations)).toEqual([]);
    const [web] = podsOf(partManifests('app'));
    if (web === undefined) throw new Error('base/app has no pod');
    const bare: Pod = { ...web, template: { ...web.template, spec: { ...web.template.spec, containers: web.template.spec.containers.map((container) => ({ ...container, livenessProbe: undefined })) } } };
    expect(probeViolations(bare)).toEqual(['Deployment/taskoid-web: container app has no livenessProbe']);
  });

  it('holds no Secret object and no plain secret value', () => {
    expect(plainSecretViolations([...sourceManifests, ...stage1, ...stage2, ...stage3])).toEqual([]);
    const planted = toManifests(parseYaml([
      'apiVersion: v1\nkind: Secret\nmetadata: { name: planted }',
      'apiVersion: v1\nkind: ConfigMap\nmetadata: { name: planted }\ndata: { BETTER_AUTH_SECRET: x }',
      'apiVersion: v1\nkind: Pod\nmetadata: { name: planted }\nspec: { containers: [{ name: c, image: i, env: [{ name: PGPASSWORD, value: x }, { name: DATABASE_URL, value: "postgres://u@db:5432/x" }] }] }',
    ].join('\n---\n')), 'planted', undefined);
    expect(plainSecretViolations(planted)).toHaveLength(4);
  });

  it('holds nothing that looks like a credential in any file', () => {
    for (const file of allFiles) expect(credentialHits(readFileSync(file, 'utf8')), rel(file)).toEqual([]);
    const planted = [
      ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' '),
      ['postgres://taskoid_app', 'hunter2hunter2@taskoid-postgres:5432/taskoid'].join(':'),
      ['tskey', 'auth', 'kAbCdEf123456'].join('-'),
      ['ghp', 'a'.repeat(36)].join('_'),
      ['AKIA', 'ABCDEFGHIJKLMNOP'].join(''),
    ];
    for (const sample of planted) expect(credentialHits(sample), sample.slice(0, 12)).toHaveLength(1);
  });

  it('exposes no NodePort or LoadBalancer Service', () => {
    const services = sourceManifests.filter(({ object }) => object.kind === 'Service');
    expect(services.map(({ object }) => object.metadata.name).sort()).toEqual(['<DATABASE_HOST>', 'taskoid-postgres', 'taskoid-web']);
    for (const { raw, object } of services) {
      const { spec } = z.looseObject({ spec: z.looseObject({ type: z.string().default('ClusterIP'), ports: z.array(z.looseObject({ nodePort: z.number().optional() })).default([]) }) }).parse(raw);
      expect(spec.type, object.metadata.name).toBe(object.metadata.name === '<DATABASE_HOST>' ? 'ExternalName' : 'ClusterIP');
      expect(spec.ports.filter((port) => port.nodePort !== undefined), object.metadata.name).toEqual([]);
    }
  });

  it('keeps persistent storage inside the namespace quota', () => {
    const claims = new Map<string, number[]>();
    const add = (namespace: string | undefined, storage: string): void => {
      const key = namespace ?? 'unknown';
      claims.set(key, [...(claims.get(key) ?? []), gibibytes(storage)]);
    };
    for (const { object, namespace, raw } of sourceManifests) {
      if (object.kind === 'PersistentVolumeClaim') {
        const claim = z.looseObject({ spec: z.looseObject({ resources: z.object({ requests: z.object({ storage: z.string() }) }) }) }).parse(raw);
        add(namespace, claim.spec.resources.requests.storage);
        expect(object.metadata.annotations['kustomize.toolkit.fluxcd.io/prune'], object.metadata.name).toBe('disabled');
      }
      if (object.kind === 'StatefulSet') {
        for (const template of workloadSchema.parse(raw).spec.volumeClaimTemplates) add(namespace, template.spec.resources.requests.storage);
      }
    }
    expect([...claims.keys()]).toEqual(['taskoid']);
    for (const sizes of claims.values()) {
      expect(sizes.length).toBeLessThanOrEqual(2);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(5);
      expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(5);
    }
  });

  it('denies all traffic by default and only opens explicit, narrow paths', () => {
    const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', '127.0.0.0/8'];
    const policiesIn = (manifests: Manifest[]): { name: string; namespace: string | undefined; spec: z.infer<typeof networkPolicySchema>['spec'] }[] =>
      manifests.filter(({ object }) => object.kind === 'NetworkPolicy')
        .map(({ object, namespace, raw }) => ({ name: object.metadata.name, namespace, spec: networkPolicySchema.parse(raw).spec }));
    const denyAll = { podSelector: { matchLabels: {} }, policyTypes: ['Ingress', 'Egress'] };
    const selects = (selector: Record<string, string>, labels: Record<string, string>): boolean =>
      Object.entries(selector).every(([key, value]) => labels[key] === value);

    for (const [namespace, parts, bootstrapped] of [['taskoid', PROD_PARTS, true], ['taskoid', REHEARSAL_PARTS, true], ['taskoid-drill', ['drill'], false]] as const) {
      const manifests = parts.flatMap(partManifests);
      const policies = policiesIn(manifests);
      const pods = podsOf(manifests);
      expect(policies.find((policy) => policy.name === 'default-deny')?.spec, namespace).toEqual(denyAll);
      if (bootstrapped) expect(policiesIn(stage2).find((policy) => policy.name === 'default-deny' && policy.namespace === namespace)?.spec, namespace).toEqual(denyAll);
      for (const policy of policies) {
        const label = `${namespace}/${policy.name}`;
        expect(policy.namespace, label).toBe(namespace);
        if (policy.name === 'default-deny') continue;
        for (const rule of policy.spec.ingress ?? []) {
          expect(rule.from.length, label).toBeGreaterThan(0);
          expect(rule.from.filter((peer) => peer.ipBlock !== undefined), label).toEqual([]);
          expect(rule.ports.length, label).toBeGreaterThan(0);
        }
        for (const rule of policy.spec.egress ?? []) {
          expect(rule.to.length, label).toBeGreaterThan(0);
          expect(rule.ports.length, label).toBeGreaterThan(0);
          for (const peer of rule.to) {
            if (peer.ipBlock === undefined) continue;
            if (policy.name === 'tailnet-egress' && peer.ipBlock.cidr === KUBE_API_CIDR) continue;
            if (policy.name === 'db-clients-egress' && peer.ipBlock.cidr === DATABASE_CIDR) {
              expect(rule.ports, label).toEqual([{ protocol: 'TCP', port: '<DATABASE_PORT>' }]);
              continue;
            }
            expect(peer.ipBlock.cidr, label).toBe('0.0.0.0/0');
            expect(peer.ipBlock.except, label).toEqual(expect.arrayContaining(PRIVATE));
          }
        }
        const selector = policy.spec.podSelector.matchLabels;
        if (Object.keys(selector).length === 0) expect(policy.name, label).toBe('allow-dns');
        else if (policy.name !== 'acme-solver-ingress') expect(pods.filter((pod) => selects(selector, pod.template.metadata.labels)).length, label).toBeGreaterThan(0);
      }
      for (const pod of pods) {
        const labels = pod.template.metadata.labels;
        const reachesDatabase = containersOf(pod).some((container) => container.envFrom.some((source) => /-env$/.test(source.secretRef?.name ?? '')) || envOf(container)['PGHOST'] === 'taskoid-postgres');
        if (reachesDatabase) expect(labels['taskoid/db-client'], pod.owner).toBe('true');
      }
    }
  });

  it.each(['ingress', 'egress'])('rejects a NetworkPolicy that widens an %s port with endPort', (direction) => {
    const rule = { ports: [{ protocol: 'TCP', port: 6443, endPort: 65535 }] };
    const widened = { spec: { podSelector: { matchLabels: {} }, policyTypes: ['Ingress', 'Egress'], [direction]: [rule] } };
    const parsed = networkPolicySchema.safeParse(widened);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues).toContainEqual(expect.objectContaining({ code: 'unrecognized_keys', keys: ['endPort'], path: ['spec', direction, 0, 'ports', 0] }));
  });

  it('opens egress per workload only to DNS, the database, public HTTPS and, for tailscaled, the API server that keeps its state', () => {
    const matrixOf = (...groups: (readonly Part[])[]): Record<string, string[]> => Object.fromEntries(groups.flatMap((parts) => {
      const manifests = parts.flatMap(partManifests);
      const policies = manifests.filter(({ object }) => object.kind === 'NetworkPolicy').map(({ raw }) => networkPolicySchema.parse(raw).spec);
      return podsOf(manifests).map((pod) => [pod.owner, egressOf(pod, policies)]);
    }));
    const dns = ['cluster TCP/53', 'cluster UDP/53'];
    const database = 'database TCP/<DATABASE_PORT>';
    expect(matrixOf(PROD_PARTS)).toEqual({
      'Deployment/taskoid-tailnet': [...dns, database, 'kube-api TCP/6443', 'public TCP/443', 'public UDP/3478', 'public UDP/41641'].sort(),
      'Deployment/taskoid-web': [...dns, database, 'public TCP/443'].sort(),
      'Job/taskoid-migrate': [...dns, database].sort(),
    });
    expect(matrixOf(REHEARSAL_PARTS, ['drill'])).toEqual({
      'CronJob/taskoid-postgres-backup': [...dns, 'cluster TCP/5432', 'public TCP/443'].sort(),
      'CronJob/taskoid-restore-verify': [...dns, 'public TCP/443'].sort(),
      'Deployment/taskoid-tailnet': [...dns, 'cluster TCP/5432', 'kube-api TCP/6443', 'public TCP/443', 'public UDP/3478', 'public UDP/41641'].sort(),
      'Deployment/taskoid-web': [...dns, 'cluster TCP/5432', 'public TCP/443'].sort(),
      'Job/taskoid-migrate': [...dns, 'cluster TCP/5432'].sort(),
      'StatefulSet/taskoid-postgres': dns,
    });
  });

  it('keeps the cutover one overlay away from the baseline and the web settings inside the server schema', () => {
    const overlay = (name: string): string => join(k8sRoot, 'overlays/prod-1', name);
    const baseline = readKustomization(overlay(BASELINE_OVERLAY));
    const cutover = readKustomization(overlay(CUTOVER_OVERLAY));
    expect(cutover.resources).toEqual(baseline.resources);
    expect([baseline.patches.map((patch) => patch.path), cutover.patches.map((patch) => patch.path)]).toEqual([['web-stopped.yaml', 'migrations-schema.yaml'], ['oauth-server.yaml', '../app/migrations-schema.yaml']]);
    const dataOf = (raw: unknown): Record<string, string> => z.looseObject({ data: z.record(z.string(), z.string()) }).parse(raw).data;
    const patch = dataOf(parseYaml(readFileSync(join(overlay(CUTOVER_OVERLAY), 'oauth-server.yaml'), 'utf8'))[0]);
    expect(patch).toEqual({ TASKOID_AUTH_MODE: 'better-auth', SIGN_IN_POLICY: 'together-only', OAUTH_SERVER: 'on' });
    expect(WEB_CONFIG_KEYS.filter((key) => !SERVER_ENV_KEYS.has(key))).toEqual([]);
    const outsideSchema = (data: Record<string, string>): string[] =>
      Object.keys(data).filter((key) => !SERVER_ENV_KEYS.has(key) || !WEB_CONFIG_KEYS.includes(key));
    const webConfig = partManifests('app').find(({ object }) => object.kind === 'ConfigMap' && object.metadata.name === 'taskoid-web-config');
    expect(outsideSchema(dataOf(webConfig?.raw))).toEqual([]);
    expect(Object.values(dataOf(webConfig?.raw))).not.toContain('tailscale-single-owner');
    if (which('kubectl') === '') return;
    const rendered = (name: string): Extract<ReturnType<typeof renderOverlay>, { kind: 'ok' }> => {
      const result = renderOverlay(renderProd1, name, exampleParams);
      if (result.kind === 'error') throw new Error(result.message);
      return result;
    };
    const before = rendered(BASELINE_OVERLAY);
    const after = rendered(CUTOVER_OVERLAY);
    expect(stageProblems(before.manifests, 'baseline')).toEqual([]);
    expect(stageProblems(after.manifests, 'cutover')).toEqual([]);
    expect(stageDifferences(before.manifests, after.manifests)).toEqual([]);
    expect(stageConfigProblems(after.manifests, exampleParams, 'cutover')).toEqual([]);
    expect(webProblems(after.manifests, 'cutover')).toEqual([]);
    expect(after.text).not.toContain('tailscale-single-owner');
    expect(outsideSchema(configMapData(after.manifests, 'taskoid-web-config') ?? {})).toEqual([]);
    expect(ownerLinkProblems(rendered('migrate-cutover').manifests)).toEqual([]);
    expect(migrationOnlyProblems(rendered('migrate').manifests)).toEqual([]);
    const testStack = render(join(k8sRoot, 'overlays/test-1/stack'));
    expect(testStack.status, testStack.stderr).toBe(0);
    const testManifests = parseManifests(testStack.stdout);
    expect(testManifests.kind === 'ok' ? ownerLinkProblems(testManifests.manifests) : [testManifests.message]).toEqual([]);
  }, 60_000);

  it('renders the own-accounts stage without a Together value, a mail transport or a tailnet listener', () => {
    if (which('kubectl') === '') return;
    const params = new Map([...exampleParams].filter(([key]) => !/^(TOGETHER|OWNER)_/.test(key)));
    const rendered = (name: string): Extract<ReturnType<typeof renderOverlay>, { kind: 'ok' }> => {
      const result = renderOverlay(renderProd1, name, params);
      if (result.kind === 'error') throw new Error(result.message);
      return result;
    };
    const serving = rendered(OWN_ACCOUNTS_OVERLAY);
    const stopped = rendered(OWN_ACCOUNTS_STOPPED_OVERLAY);
    const migrate = rendered('migrate-own-accounts');
    for (const { text } of [serving, stopped, migrate]) {
      expect(text).not.toMatch(/TOGETHER|<OWNER_|tailscale|tailnet/i);
      expect([...text.matchAll(/<[A-Z0-9_]+>/g)].map(([placeholder]) => placeholder).filter((placeholder) => !['<APP_DIGEST>', '<CONFIG_REVISION>', '<RELEASE_SHA>', '<POD_CIDR>'].includes(placeholder))).toEqual([]);
    }
    expect(stageConfigProblems(serving.manifests, params, 'own-accounts')).toEqual([]);
    expect(webProblems(serving.manifests, 'own-accounts')).toEqual([]);
    expect(stageProblems(serving.manifests, 'own-accounts')).toEqual([]);
    expect(stageProblems(stopped.manifests, 'own-accounts-stopped')).toEqual([]);
    expect(stageDifferences(stopped.manifests, serving.manifests)).toEqual([]);
    expect(migrationOnlyProblems(migrate.manifests)).toEqual([]);
    const config = configMapData(serving.manifests, 'taskoid-web-config') ?? {};
    expect(Object.keys(config).filter((key) => !WEB_CONFIG_KEYS.includes(key))).toEqual([]);
    const booted = parseEnv({
      ...config, AUTH_TRUSTED_PROXIES: '10.42.0.0/16', NODE_ENV: 'production', DATABASE_URL: 'postgresql://app@db.example.test/taskoid',
      BETTER_AUTH_SECRET: 'fixture-secret-of-at-least-thirty-two-characters', TOKEN_PEPPERS: '1:fixture-pepper-of-at-least-thirty-two-characters',
    });
    expect(booted.success ? [] : booted.error.issues).toEqual([]);
  }, 60_000);

  it('pins the complete stage 2 inventory and raw RBAC and covers every object applied by Flux', () => {
    expect(bootstrapInventory(stage2)).toStrictEqual([
      'v1 ServiceAccount taskoid-gitops/taskoid-reconciler',
      'v1 ServiceAccount taskoid/taskoid-tailnet',
      'rbac.authorization.k8s.io/v1 Role taskoid/taskoid-reconciler',
      'rbac.authorization.k8s.io/v1 Role taskoid/taskoid-tailnet',
      'rbac.authorization.k8s.io/v1 RoleBinding taskoid/taskoid-reconciler',
      'rbac.authorization.k8s.io/v1 RoleBinding taskoid/taskoid-tailnet',
      'networking.k8s.io/v1 NetworkPolicy taskoid/default-deny',
    ].sort());
    const rbac = stage2.filter(({ object }) => ['Role', 'RoleBinding'].includes(object.kind)).map(({ object, namespace, raw }) => {
      if (typeof raw !== 'object' || raw === null) throw new Error('RBAC document is not an object');
      return [`${object.kind} ${namespace}/${object.metadata.name}`, object.kind === 'Role'
        ? { rules: 'rules' in raw ? raw.rules : undefined }
        : { roleRef: 'roleRef' in raw ? raw.roleRef : undefined, subjects: 'subjects' in raw ? raw.subjects : undefined }];
    }).sort();
    expect(rbac).toStrictEqual(Object.entries({
      'Role taskoid/taskoid-reconciler': { rules: [
        { apiGroups: ['apps'], resources: ['deployments'], verbs: ['create'] },
        { apiGroups: ['apps'], resources: ['deployments'], resourceNames: ['taskoid-web', 'taskoid-tailnet'], verbs: ['get', 'update', 'patch', 'delete'] },
        { apiGroups: ['apps'], resources: ['replicasets'], verbs: ['list'] },
        { apiGroups: [''], resources: ['pods'], verbs: ['list'] },
        { apiGroups: ['batch'], resources: ['jobs'], verbs: ['create'] },
        { apiGroups: ['batch'], resources: ['jobs'], resourceNames: ['taskoid-migrate'], verbs: ['get', 'update', 'patch', 'delete'] },
        { apiGroups: [''], resources: ['services', 'configmaps'], verbs: ['create'] },
        { apiGroups: [''], resources: ['services'], resourceNames: ['taskoid-web', '<DATABASE_HOST>'], verbs: ['get', 'update', 'patch', 'delete'] },
        { apiGroups: [''], resources: ['configmaps'], resourceNames: ['taskoid-web-config', 'taskoid-migrate-config', 'taskoid-tailnet-config', 'taskoid-database-ca'], verbs: ['get', 'update', 'patch', 'delete'] },
        { apiGroups: ['networking.k8s.io'], resources: ['ingresses', 'networkpolicies'], verbs: ['create'] },
        { apiGroups: ['networking.k8s.io'], resources: ['ingresses'], resourceNames: ['taskoid-web'], verbs: ['get', 'update', 'patch', 'delete'] },
        { apiGroups: ['networking.k8s.io'], resources: ['networkpolicies'], resourceNames: ['default-deny', 'allow-dns', 'web-ingress', 'web-egress', 'db-clients-egress', 'tailnet-egress', 'acme-solver-ingress'], verbs: ['get', 'update', 'patch', 'delete'] },
      ] },
      'Role taskoid/taskoid-tailnet': { rules: [
        { apiGroups: [''], resources: ['secrets'], resourceNames: ['taskoid-tailscale-state'], verbs: ['get', 'update', 'patch'] },
      ] },
      'RoleBinding taskoid/taskoid-reconciler': {
        roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'taskoid-reconciler' },
        subjects: [{ kind: 'ServiceAccount', name: 'taskoid-reconciler', namespace: 'taskoid-gitops' }],
      },
      'RoleBinding taskoid/taskoid-tailnet': {
        roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'taskoid-tailnet' },
        subjects: [{ kind: 'ServiceAccount', name: 'taskoid-tailnet', namespace: 'taskoid' }],
      },
    }).sort());
    const RESOURCE_BY_KIND: Record<string, readonly [string, string]> = {
      Deployment: ['apps', 'deployments'],
      StatefulSet: ['apps', 'statefulsets'],
      Job: ['batch', 'jobs'],
      CronJob: ['batch', 'cronjobs'],
      Service: ['', 'services'],
      ConfigMap: ['', 'configmaps'],
      PersistentVolumeClaim: ['', 'persistentvolumeclaims'],
      Ingress: ['networking.k8s.io', 'ingresses'],
      NetworkPolicy: ['networking.k8s.io', 'networkpolicies'],
    };
    const roleFor = (namespace: string): z.infer<typeof roleSchema>['rules'] => {
      const role = stage2.find(({ object }) => object.kind === 'Role' && object.metadata.name === 'taskoid-reconciler' && object.metadata.namespace === namespace);
      if (role === undefined) throw new Error(`no reconciler Role in ${namespace}`);
      return roleSchema.parse(role.raw).rules;
    };
    const missing: string[] = [];
    for (const [namespace, parts] of [['taskoid', PROD_PARTS]] as const) {
      const rules = roleFor(namespace);
      for (const { object } of parts.flatMap(partManifests)) {
        const target = RESOURCE_BY_KIND[object.kind];
        const id = `${namespace} ${object.kind}/${object.metadata.name}`;
        if (target === undefined) {
          missing.push(`${id}: the reconciler has no rule for this kind`);
          continue;
        }
        const [group, resource] = target;
        const matching = rules.filter((rule) => rule.apiGroups.includes(group) && rule.resources.includes(resource));
        if (!matching.some((rule) => (rule.resourceNames?.length ?? 0) === 0 && rule.verbs.includes('create'))) missing.push(`${id}: no create rule`);
        if (!matching.some((rule) => rule.resourceNames?.includes(object.metadata.name) === true && ['get', 'update', 'patch'].every((verb) => rule.verbs.includes(verb)))) missing.push(`${id}: not named in the Role`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('creates two namespaces under the restricted Pod Security standard', () => {
    expect(bootstrapInventory(stage1)).toStrictEqual(['v1 Namespace -/taskoid', 'v1 Namespace -/taskoid-gitops']);
    for (const { object } of stage1) {
      for (const mode of ['enforce', 'audit', 'warn']) expect(object.metadata.labels[`pod-security.kubernetes.io/${mode}`], object.metadata.name).toBe('restricted');
    }
  });

  it('wires Flux as a verified source and suspended, ordered Kustomizations', () => {
    expect(bootstrapInventory(stage3)).toStrictEqual([
      'source.toolkit.fluxcd.io/v1 GitRepository taskoid-gitops/taskoid-production',
      'kustomize.toolkit.fluxcd.io/v1 Kustomization taskoid-gitops/taskoid-data',
      'kustomize.toolkit.fluxcd.io/v1 Kustomization taskoid-gitops/taskoid-migrate',
      'kustomize.toolkit.fluxcd.io/v1 Kustomization taskoid-gitops/taskoid-app',
    ].sort());
    const source = stage3.find(({ object }) => object.kind === 'GitRepository');
    const sourceSpec = z.looseObject({
      spec: z.looseObject({ url: z.string(), secretRef: z.object({ name: z.string() }), verify: z.object({ mode: z.string(), secretRef: z.object({ name: z.string() }) }) }),
    }).parse(source?.raw).spec;
    expect(sourceSpec.url).toBe('<PRODUCTION_REPO_SSH_URL>');
    expect(sourceSpec.verify).toEqual({ mode: 'HEAD', secretRef: { name: 'taskoid-release-signers' } });
    expect(fluxKustomizations.map(({ name, spec }) => [name, spec.path, spec.targetNamespace, spec.dependsOn.map((dependency) => dependency.name)]).sort()).toEqual([
      ['taskoid-data', './clusters/prod-1/taskoid/data', 'taskoid', []],
      ['taskoid-migrate', './clusters/prod-1/taskoid/migrate', 'taskoid', ['taskoid-data']],
      ['taskoid-app', './clusters/prod-1/taskoid/app', 'taskoid', ['taskoid-migrate']],
    ].sort());
    for (const { name, namespace, spec } of fluxKustomizations) {
      expect(namespace, name).toBe('taskoid-gitops');
      expect([spec.suspend, spec.prune], name).toEqual([true, true]);
      expect([spec.wait === true, spec.healthChecks], name).toEqual([true, undefined]);
      expect(spec.serviceAccountName, name).toBe('taskoid-reconciler');
      expect(spec.sourceRef, name).toEqual({ kind: 'GitRepository', name: 'taskoid-production' });
      expect(spec.force === true, name).toBe(name === 'taskoid-migrate');
    }
    const promote = readFileSync(join(k8sRoot, 'scripts/promote.sh'), 'utf8');
    expect(promote).toContain("parts='data migrate app'");
    expect(promote).toContain('clusters/prod-1/taskoid');
  });

  it('applies every ConfigMap and Secret in one Kustomization, upstream of every pod that reads it', () => {
    const promote = readFileSync(join(k8sRoot, 'scripts/promote.sh'), 'utf8');
    expect(promote).toContain('render tailnet app/tailnet.yaml');
    expect(fluxStages.flatMap((stage) => stage.manifests).length).toBe(prodManifests.length);
    const provisioned = provisionedOutsideFlux();
    expect(stageOrderViolations(fluxStages, provisioned)).toEqual([]);

    const jobFile = join(k8sRoot, 'base/migrate/job.yaml');
    const jobSource = readFileSync(jobFile, 'utf8');
    expect(jobSource).toContain('name: taskoid-migrate-config');
    const readsWebConfig = toManifests(parseYaml(jobSource.replace('name: taskoid-migrate-config', 'name: taskoid-web-config')), rel(jobFile), 'taskoid');
    const regressed = fluxStages.map((stage) => (stage.name === 'taskoid-migrate' ? { ...stage, manifests: [...partManifests('migrate').filter(({ object }) => object.kind !== 'Job'), ...readsWebConfig] } : stage));
    expect(stageOrderViolations(regressed, provisioned)).toEqual([
      'taskoid-migrate Job/taskoid-migrate reads ConfigMap taskoid/taskoid-web-config, which only taskoid-app applies and taskoid-migrate does not depend on it',
    ]);
    const migrateConfig = partManifests('migrate').filter(({ object }) => object.kind === 'ConfigMap');
    const shared = fluxStages.map((stage) => (stage.name === 'taskoid-app' ? { ...stage, manifests: [...stage.manifests, ...migrateConfig] } : stage));
    expect(stageOrderViolations(shared, provisioned)).toEqual(['ConfigMap taskoid/taskoid-migrate-config is applied by taskoid-migrate and taskoid-app']);
    const unprovisioned = new Set([...provisioned].filter((id) => id !== 'Secret taskoid/taskoid-migrate-env'));
    expect(stageOrderViolations(fluxStages, unprovisioned)).toEqual(['taskoid-migrate Job/taskoid-migrate reads Secret taskoid/taskoid-migrate-env, which nothing provisions']);
  });

  it('gives the migrate Job the web settings it needs with the same values', () => {
    const dataOf = (part: Part, name: string): Record<string, string> => {
      const manifest = partManifests(part).find(({ object }) => object.kind === 'ConfigMap' && object.metadata.name === name);
      if (manifest === undefined) throw new Error(`ConfigMap/${name} is missing from base/${part}`);
      return z.object({ data: z.record(z.string(), z.string()) }).parse(manifest.raw).data;
    };
    const migrate = dataOf('migrate', 'taskoid-migrate-config');
    const web = dataOf('app', 'taskoid-web-config');
    expect(Object.keys(migrate).sort()).toEqual([
      'APP_BASE_URL', 'DB_DRIVER', 'TOGETHER_OIDC_CLIENT_ID', 'TOGETHER_OIDC_ISSUER', 'TOGETHER_OIDC_OWNER_SUBJECT', 'TOGETHER_OIDC_OWNER_USER_ID', 'TOGETHER_OIDC_OWNER_WORKSPACE_ID',
    ]);
    expect(Object.fromEntries(Object.keys(migrate).map((key) => [key, web[key]]))).toEqual(migrate);
  });

  it('runs prod-1 on an external database: CA mounted, grants after migrations, nothing stateful in the cluster', () => {
    expect(prodManifests.filter(({ object }) => ['StatefulSet', 'PersistentVolumeClaim', 'CronJob'].includes(object.kind)).map(({ object }) => object.metadata.name)).toEqual([]);
    for (const pod of podsOf(prodManifests)) {
      expect(pod.template.spec.volumes.find((volume) => volume.name === 'database-ca')?.configMap, pod.owner).toEqual({ name: 'taskoid-database-ca', optional: true });
      const clients = containersOf(pod).filter((container) => container.name !== 'tailscaled');
      for (const container of clients) expect(container.volumeMounts, pod.owner).toContainEqual({ name: 'database-ca', mountPath: '/database-ca', readOnly: true });
    }
    expect(readFileSync(join(k8sRoot, 'scripts/first-account.sh'), 'utf8')).toContain('mountPath: /database-ca');
    for (const overlay of ['migrate', 'migrate-cutover', 'migrate-own-accounts']) expect(readKustomization(join(k8sRoot, 'overlays/prod-1', overlay)).patches.map((patch) => patch.path.split('/').at(-1))).toContain('managed-database.yaml');
    expect(readKustomization(join(k8sRoot, 'overlays/prod-1/data')).resources).toEqual(['../../../base/managed-data']);
  });

  it('keeps the migration ledger in public for every prod-1 part and in the default schema on test-1', () => {
    if (which('kubectl') === '') return;
    const ledgers = (overlay: string): string[] => [...render(join(k8sRoot, 'overlays', overlay)).stdout.matchAll(/^  DATABASE_MIGRATIONS_SCHEMA: (.*)$/gm)].map((match) => match[1] ?? '');
    for (const part of ['app', 'app-cutover', 'app-own-accounts', 'app-own-accounts-stopped', 'migrate', 'migrate-cutover', 'migrate-own-accounts', 'tailnet']) expect(ledgers(`prod-1/${part}`), part).toEqual(['public']);
    expect(ledgers('test-1/stack')).toEqual([]);
  }, 60_000);

  it('keeps the hourly encrypted backup with a separate uploader', () => {
    const spec = cronJob('data', 'taskoid-postgres-backup');
    const job = spec.jobTemplate.spec;
    expect([spec.schedule, spec.timeZone, spec.concurrencyPolicy, job.backoffLimit, job.activeDeadlineSeconds]).toEqual(['7 * * * *', 'Etc/UTC', 'Forbid', 1, 2700]);
    const [backup, upload] = job.template.spec.containers;
    expect(job.template.spec.containers.map((container) => container.name)).toEqual(['backup', 'upload']);
    expect(backup?.command).toEqual(['sh', '/scripts/run-backup.sh']);
    expect(job.template.spec.volumes.find((volume) => volume.name === 'backup-tmp')).toMatchObject({ emptyDir: { medium: 'Memory', sizeLimit: '256Mi' } });
    expect(upload?.command).toEqual(['sh', '/scripts/upload.sh']);
    expect(envOf(backup)).toMatchObject({ PGHOST: 'taskoid-postgres', PGUSER: 'taskoid_backup', BACKUP_PASSPHRASE_FILE: '/secrets/backup-passphrase', BACKUP_RETENTION_DAYS: '3', BACKUP_MAX_KIB: '2097152' });
    expect(backup?.env.find((variable) => variable.name === 'PGPASSWORD')?.valueFrom?.secretKeyRef).toEqual({ name: 'taskoid-backup-secrets', key: 'PGPASSWORD' });
    expect(backup?.env.map((variable) => variable.name).filter((name) => name.startsWith('RCLONE') || name.startsWith('S3_'))).toEqual([]);
    expect(upload?.env.map((variable) => variable.name)).not.toContain('PGPASSWORD');
    expect(upload?.volumeMounts.map((mount) => mount.name)).not.toContain('secrets');
    expect(job.template.metadata.labels).toMatchObject({ 'app.kubernetes.io/component': 'backup', 'taskoid/db-client': 'true' });
    const generator = readKustomization(join(k8sRoot, 'base/data')).configMapGenerator.find(({ name }) => name === 'taskoid-backup-scripts');
    expect(generator?.files).toEqual(expect.arrayContaining(['backup.sh=../../../backup/backup.sh', 'table-counts.sql=../../../backup/table-counts.sql']));
    const uploader = readFileSync(join(k8sRoot, 'base/data/scripts/upload.sh'), 'utf8');
    expect(uploader).toContain('--immutable');
    expect(uploader).toContain('.sha256');
  });

  it('keeps the weekly restore drill: fetch, scratch database, restore checks, app boot', () => {
    const spec = cronJob('drill', 'taskoid-restore-verify');
    const job = spec.jobTemplate.spec;
    expect([spec.schedule, spec.timeZone, spec.concurrencyPolicy, job.backoffLimit, job.activeDeadlineSeconds]).toEqual(['17 3 * * 0', 'Etc/UTC', 'Forbid', 0, 1800]);
    const { initContainers, containers, volumes } = job.template.spec;
    expect(initContainers.map((container) => [container.name, container.restartPolicy])).toEqual([['fetch', undefined], ['postgres', 'Always'], ['restore', undefined]]);
    expect(containers.map((container) => container.name)).toEqual(['app-check']);
    const [, scratch, restore] = initContainers;
    const [appCheck] = containers;
    expect(scratch?.args.join(' ')).toContain('listen_addresses=127.0.0.1');
    expect(envOf(restore)).toMatchObject({ RESTORE_MODE: 'direct', RESTORE_DATABASE: 'taskoid_drill', RESTORE_CONFIRM: 'taskoid_drill', PGHOST: '127.0.0.1', PASSPHRASE_FILE: '/secrets/backup-passphrase' });
    expect(Number(envOf(restore)['DRILL_AUDIT_WINDOW_SECONDS'])).toBe(3600);
    expect(Number(envOf(restore)['DRILL_MAX_DUMP_AGE_SECONDS'])).toBe(7200);
    expect(appCheck?.image).toBe('ghcr.io/coderoadpl/taskoid@sha256:<APP_DIGEST>');
    expect(envOf(appCheck)['DATABASE_URL']).toBe('postgres://drill@127.0.0.1:5432/taskoid_drill');
    expect(volumes.filter((volume) => volume.persistentVolumeClaim !== undefined)).toEqual([]);

    const createdTables = new Set(readdirSync(join(repoRoot, 'server/drizzle')).filter((name) => name.endsWith('.sql'))
      .flatMap((name) => [...readFileSync(join(repoRoot, 'server/drizzle', name), 'utf8').matchAll(/CREATE TABLE(?: IF NOT EXISTS)? "([a-z_]+)"/g)].map((match) => match[1])));
    const coreTables = (envOf(restore)['DRILL_CORE_TABLES'] ?? '').split(' ');
    expect(coreTables).toEqual(['tenants', 'user', 'tenant_admins', 'projects', 'tasks', 'audit_events']);
    const presentTables = (envOf(restore)['DRILL_PRESENT_TABLES'] ?? '').split(' ');
    expect(presentTables).toEqual(['members']);
    expect([...coreTables, ...presentTables].filter((table) => !createdTables.has(table))).toEqual([]);

    const files = readKustomization(join(k8sRoot, 'base/drill')).configMapGenerator.flatMap((generator) => generator.files);
    expect(files).toEqual(expect.arrayContaining(['restore.sh=../../../backup/restore.sh', 'table-counts.sql=../../../backup/table-counts.sql', 'owner.sql=scripts/owner.sql']));
    const verify = readFileSync(join(k8sRoot, 'base/drill/scripts/verify-restore.sh'), 'utf8');
    for (const step of ['restore.sh', 'table-counts.sql', 'owner.sql', 'freshness.sql']) expect(verify).toContain(step);
    expect(readFileSync(join(k8sRoot, 'base/drill/scripts/app-check.sh'), 'utf8')).toContain('/api/health/ready');
  });

  it('runs only entry points that exist in the server sources', () => {
    const commands = [
      ...podsOf(sourceManifests).flatMap((pod) => containersOf(pod).map((container) => [...container.command, ...container.args].join(' '))),
      ...[...yamlFiles, ...shellFiles].map((file) => readFileSync(file, 'utf8')),
    ].join('\n');
    const entryPoints = [...new Set([...commands.matchAll(/\bnode (server\/[\w./-]+\.js)\b/g)].map((match) => match[1] ?? ''))];
    expect(entryPoints).toEqual(expect.arrayContaining(['server/adapters/db/migrate.js', 'server/adapters/db/link-owner.js', 'server/app/entry.node.js']));
    expect(entryPoints.filter((entry) => !existsSync(join(repoRoot, entry.replace(/\.js$/, '.ts'))))).toEqual([]);
  });

  it('documents every referenced Secret and key in the runbook and the creation script', () => {
    const readme = readFileSync(join(k8sRoot, 'README.md'), 'utf8');
    const documented = new Map<string, Set<string>>();
    for (const row of readme.matchAll(/^\| `([a-z-]+)` \/ `([a-z-]+)` \| ([^|]*) \|/gm)) {
      documented.set(`${row[1]}/${row[2]}`, new Set([...(row[3] ?? '').matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '')));
    }
    const listed = spawnSync('sh', [join(k8sRoot, 'scripts/create-secrets.sh'), '--list', '--with-tailnet'], { encoding: 'utf8' });
    expect(listed.status, listed.stderr).toBe(0);
    const created = new Map<string, Set<string>>();
    for (const line of listed.stdout.trim().split('\n')) {
      const [secret = '', key = ''] = line.split(' ');
      created.set(secret, new Set([...(created.get(secret) ?? []), key]));
    }
    const MANAGED = new Set(['taskoid/taskoid-tailscale-state', 'taskoid/taskoid-web-tls']);
    const referenced = new Map<string, Set<string>>();
    const note = (namespace: string | undefined, name: string, keys: string[]): void => {
      const id = `${namespace ?? 'unknown'}/${name}`;
      referenced.set(id, new Set([...(referenced.get(id) ?? []), ...keys]));
    };
    for (const pod of podsOf(prodManifests)) {
      for (const pull of pod.template.spec.imagePullSecrets) note(pod.namespace, pull.name, ['.dockerconfigjson']);
      for (const volume of pod.template.spec.volumes) {
        if (volume.secret !== undefined) note(pod.namespace, volume.secret.secretName, volume.secret.items.map((item) => item.key));
      }
      for (const container of containersOf(pod)) {
        for (const source of container.envFrom) if (source.secretRef !== undefined) note(pod.namespace, source.secretRef.name, []);
        for (const variable of container.env) {
          const reference = variable.valueFrom?.secretKeyRef;
          if (reference !== undefined) note(pod.namespace, reference.name, [reference.key]);
          if (variable.name === 'TS_KUBE_SECRET' && variable.value !== undefined) note(pod.namespace, variable.value, []);
        }
      }
    }
    note('taskoid', 'taskoid-web-tls', []);
    note('taskoid-gitops', 'taskoid-git', ['identity', 'identity.pub', 'known_hosts']);
    note('taskoid-gitops', 'taskoid-release-signers', []);
    expect(readFileSync(join(k8sRoot, 'base/app/ingress.yaml'), 'utf8')).toContain('secretName: taskoid-web-tls');

    expect([...referenced.keys()].sort()).toEqual([...documented.keys()].sort());
    for (const [secret, keys] of referenced) {
      for (const key of keys) expect(documented.get(secret)?.has(key), `${secret} ${key} in the runbook`).toBe(true);
      if (MANAGED.has(secret)) continue;
      for (const key of keys) expect(created.get(secret)?.has(key), `${secret} ${key} in create-secrets.sh`).toBe(true);
    }
    expect([...created.keys()].filter((secret) => !documented.has(secret))).toEqual([]);
    for (const [secret, keys] of created) {
      for (const key of keys) expect(documented.get(secret)?.has(key), `${secret} ${key} in the runbook`).toBe(true);
    }

    for (const pod of podsOf(prodManifests)) {
      for (const volume of pod.template.spec.volumes) {
        expect(volume.secret?.secretName, `${pod.owner} volume`).not.toBe('taskoid-registry');
      }
      for (const container of containersOf(pod)) {
        for (const source of container.envFrom) {
          expect(source.secretRef?.name, `${pod.owner} envFrom`).not.toBe('taskoid-registry');
        }
        for (const variable of container.env) {
          expect(variable.valueFrom?.secretKeyRef?.name, `${pod.owner} env`).not.toBe('taskoid-registry');
        }
      }
    }
  });

  it('keeps the mock issuer inside the test-1 overlay', () => {
    const rehearsalRoot = join(k8sRoot, 'overlays/test-1');
    const mentions = (text: string): boolean => /mock[-_]?(?:oidc[-_]?)?issuer|overlays\/test-1|\.\.\/test-1/i.test(text);
    const outside = allFiles.filter((file) => !file.startsWith(rehearsalRoot) && file !== join(k8sRoot, 'README.md'));
    expect(outside.filter((file) => mentions(file) || mentions(readFileSync(file, 'utf8'))).map(rel)).toEqual([]);
    expect(kustomizationDirs.filter((dir) => mentions(readFileSync(join(dir, 'kustomization.yaml'), 'utf8'))).map(rel)).toEqual(['ops/k8s/overlays/test-1/stack']);
    if (which('kubectl') === '') return;
    const rendersIssuer = kustomizationDirs.filter((dir) => mentions(render(dir).stdout)).map(rel);
    expect(rendersIssuer).toEqual(['ops/k8s/overlays/test-1/stack']);
  }, 120_000);

  it('points the rehearsal app at the mock issuer and publishes only its OIDC listener', () => {
    if (which('kubectl') === '') return;
    const rendered = toManifests(parseYaml(render(join(k8sRoot, 'overlays/test-1/stack')).stdout), 'overlays/test-1/stack', undefined);
    const rawOf = (kind: string, name: string): unknown => rendered.find(({ object }) => object.kind === kind && object.metadata.name === name)?.raw;
    const configSchema = z.looseObject({ data: z.record(z.string(), z.string()) });
    const ingressSchema = z.looseObject({
      metadata: z.looseObject({ annotations: labelsSchema }),
      spec: z.looseObject({
        tls: z.unknown().optional(),
        rules: z.array(z.object({ host: z.string(), http: z.object({ paths: z.array(z.looseObject({ path: z.string() })) }) })),
      }),
    });
    const issuerUrl = configSchema.parse(rawOf('ConfigMap', 'taskoid-web-config')).data.TOGETHER_OIDC_ISSUER;
    expect(configSchema.parse(rawOf('ConfigMap', 'taskoid-migrate-config')).data.TOGETHER_OIDC_ISSUER).toBe(issuerUrl);

    const ingresses = ['taskoid-web', 'taskoid-mock-issuer'].map((name) => ingressSchema.parse(rawOf('Ingress', name)));
    expect(ingresses.map(({ metadata, spec }) => [metadata.annotations, spec.tls])).toEqual(
      ingresses.map(() => [{ 'traefik.ingress.kubernetes.io/router.entrypoints': 'web' }, undefined]),
    );
    const [rule] = ingresses[1]?.spec.rules ?? [];
    expect(`https://${rule?.host ?? ''}${rule?.http.paths[0]?.path ?? ''}`).toBe(issuerUrl);

    const web = podsOf(rendered).find((pod) => pod.owner === 'Deployment/taskoid-web')?.template.spec;
    const issuer = web?.containers.find((container) => container.name === 'mock-issuer');
    const app = web?.containers.find((container) => container.name === 'app');
    expect(web?.containers.map((container) => container.name).sort()).toEqual(['app', 'mock-issuer']);
    expect(web?.hostAliases).toEqual([{ ip: '127.0.0.1', hostnames: [rule?.host] }]);
    expect(envOf(app).NODE_EXTRA_CA_CERTS).toBe('/mock-issuer-ca/ca.crt');
    expect(app?.volumeMounts.map((mount) => mount.name)).not.toContain('mock-issuer-tls');
    expect(issuer?.ports).toEqual([{ name: 'issuer', containerPort: Number(envOf(issuer).MOCK_ISSUER_HTTP_PORT) }]);
    expect(z.looseObject({ spec: z.looseObject({ ports: z.array(z.looseObject({ targetPort: z.string() })) }) }).parse(rawOf('Service', 'taskoid-mock-issuer')).spec.ports.map((port) => port.targetPort)).toEqual(['issuer']);
    expect(networkPolicySchema.parse(rawOf('NetworkPolicy', 'mock-issuer-ingress')).spec.ingress?.map((entry) => entry.ports)).toEqual([[{ protocol: 'TCP', port: 8080 }]]);
  }, 60_000);

  it('declares every placeholder a promotion must fill', () => {
    const placeholders = (files: string[]): string[] =>
      [...new Set(files.flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/<([A-Z][A-Z0-9_]*)>/g)].map((match) => match[1] ?? '')))].sort();
    const parameters = readFileSync(join(k8sRoot, 'overlays/prod-1/params.example.env'), 'utf8').trim().split('\n').map((line) => line.slice(0, line.indexOf('=')));
    const promoted = placeholders(yamlFiles.filter((file) => ['base/app', 'base/managed-data', 'base/migrate', 'base/tailnet', 'overlays/prod-1'].some((dir) => file.startsWith(join(k8sRoot, dir, '/')))));
    expect(promoted).toEqual([...parameters, 'APP_DIGEST', 'CONFIG_REVISION', 'RELEASE_SHA'].sort());
    expect(placeholders(yamlFiles.filter((file) => file.startsWith(join(k8sRoot, 'bootstrap'))))).toEqual(['DATABASE_HOST', 'PRODUCTION_REPO_SSH_URL']);
    expect(placeholders(yamlFiles.filter((file) => file.startsWith(join(k8sRoot, 'overlays/test-1'))))).toEqual(['APP_DIGEST', 'REHEARSAL_PATH', 'TASKOID_HOST']);
    const example = readFileSync(join(k8sRoot, 'overlays/prod-1/params.example.env'), 'utf8');
    expect(example.match(/[a-z0-9-]+\.[a-z0-9.-]+/g)?.filter((host) => !/(^|\.)example\.test$|\.example-tailnet\.ts\.net$|^10\.42\.0\.0$|^192\.0\.2\.[12]0$/.test(host))).toEqual([]);
    for (const [name, annotation] of [['Deployment/taskoid-web', 'taskoid/config-revision'], ['Job/taskoid-migrate', 'taskoid/release-sha'], ['CronJob/taskoid-restore-verify', 'taskoid/release-sha']] as const) {
      expect(podsOf(sourceManifests).find((pod) => pod.owner === name)?.template.metadata.annotations[annotation], name).toMatch(/^<[A-Z_]+>$/);
    }
  });

  it('ships shell scripts that parse, stop on errors and keep secrets off the command line', () => {
    expect(shellFiles).toHaveLength(15);
    for (const file of shellFiles) {
      const source = readFileSync(file, 'utf8');
      expect(spawnSync('sh', ['-n', file], { encoding: 'utf8' }).status, rel(file)).toBe(0);
      expect(source.startsWith('#!/bin/sh\nset -eu\n'), rel(file)).toBe(true);
      expect(source, rel(file)).not.toMatch(/--from-literal|--password[= ]|PGPASSWORD=\S/);
    }
    const readback = readFileSync(join(k8sRoot, 'scripts/readback.sh'), 'utf8');
    expect(readback).not.toMatch(/\b(apply|create|delete|patch|replace|scale|edit|annotate|label|rollout|cordon|drain)\b/);
    for (const script of ['create-secrets.sh', 'promote.sh', 'readback.sh', 'restore.sh', 'bootstrap-roles.sh', 'first-account.sh', 'password-link.sh', 'database-shell.sh', 'rollback-cutover.sh']) expect(existsSync(join(k8sRoot, 'scripts', script)), script).toBe(true);
  });
});
