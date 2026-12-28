import { createRequire } from 'node:module';

import { z } from 'zod';

const requireFromKnip = createRequire(createRequire(import.meta.url).resolve('knip'));
const yaml = z.object({
  parseAllDocuments: z.custom<(source: string) => { errors: unknown[]; toJS: () => unknown }[]>((value) => typeof value === 'function'),
}).parse(requireFromKnip('yaml'));

export const APP_NAMESPACE = 'taskoid';
export const WEB_DEPLOYMENT = 'taskoid-web';
export const WEB_CONFIG = 'taskoid-web-config';
export const APP_ENV_SECRET = 'taskoid-app-env';
export const MIGRATE_JOB = 'taskoid-migrate';
export const MIGRATE_CONFIG = 'taskoid-migrate-config';
export const OWNER_LINK_ENTRY = 'server/adapters/db/link-owner.js';

const PLACEHOLDER_WORDS = new Set([
  'example', 'placeholder', 'pending', 'todo', 'tbd', 'changeme', 'unknown', 'dummy', 'fake', 'sample', 'unset', 'none', 'null', 'enrolment', 'enrollment',
]);

export const isPlaceholderSubject = (value: string): boolean =>
  value.toLowerCase().split(/[^a-z0-9]+/).some((word) => PLACEHOLDER_WORDS.has(word));
export const AUTH_STAGE_ANNOTATION = 'taskoid/auth-stage';

/** The stages that serve users; `baseline` is the stopped state of `cutover`. */
export const SERVING_STAGES = ['cutover', 'own-accounts'] as const;
export type ServingStage = (typeof SERVING_STAGES)[number];
export const isServingStage = (value: string): value is ServingStage => SERVING_STAGES.some((stage) => stage === value);

export const STAGE_SIGN_IN_POLICY = {
  cutover: 'together-only',
  'own-accounts': 'closed-registration',
} as const satisfies Record<ServingStage, string>;

export const SECRET_NAME = /SECRET|PASSWORD|PASSPHRASE|TOKEN|AUTHKEY|ACCESS_KEY|PEPPER|DSN|DATABASE_URL|ENCRYPTION_KEY|OAUTH_KEYS/;

const stringMap = z.record(z.string(), z.string());

const metadataSchema = z.looseObject({
  name: z.string(),
  namespace: z.string().optional(),
  annotations: stringMap.optional(),
});

const objectSchema = z.looseObject({ apiVersion: z.string(), kind: z.string(), metadata: metadataSchema });

export interface Manifest {
  readonly kind: string;
  readonly name: string;
  readonly raw: unknown;
}

const nameRef = z.looseObject({ name: z.string() });

const containerSchema = z.looseObject({
  name: z.string(),
  command: z.array(z.string()).default([]),
  env: z.array(z.looseObject({
    name: z.string(),
    value: z.string().optional(),
    valueFrom: z.looseObject({ secretKeyRef: z.looseObject({ name: z.string(), key: z.string() }).optional() }).optional(),
  })).default([]),
  envFrom: z.array(z.looseObject({ configMapRef: nameRef.optional(), secretRef: nameRef.optional() })).default([]),
  securityContext: z.looseObject({
    allowPrivilegeEscalation: z.boolean().optional(),
    readOnlyRootFilesystem: z.boolean().optional(),
    capabilities: z.looseObject({ drop: z.array(z.string()).default([]) }).optional(),
  }).optional(),
});

export type Container = z.infer<typeof containerSchema>;

const templateSchema = z.looseObject({
  metadata: z.looseObject({ annotations: stringMap.optional() }).optional(),
  spec: z.looseObject({
    automountServiceAccountToken: z.boolean().optional(),
    securityContext: z.looseObject({ runAsNonRoot: z.boolean().optional() }).optional(),
    containers: z.array(containerSchema),
    initContainers: z.array(containerSchema).default([]),
  }),
});

export type PodTemplate = z.infer<typeof templateSchema>;

const workloadSchemas = {
  Deployment: z.looseObject({ spec: z.looseObject({ replicas: z.number().int().optional(), template: templateSchema }) }),
  StatefulSet: z.looseObject({ spec: z.looseObject({ template: templateSchema }) }),
  Job: z.looseObject({ spec: z.looseObject({ template: templateSchema }) }),
  CronJob: z.looseObject({ spec: z.looseObject({ jobTemplate: z.looseObject({ spec: z.looseObject({ template: templateSchema }) }) }) }),
} as const;

const configMapSchema = z.looseObject({ data: stringMap.default({}) });

export type ParsedManifests =
  | { readonly kind: 'ok'; readonly manifests: readonly Manifest[] }
  | { readonly kind: 'error'; readonly message: string };

export const parseManifests = (source: string): ParsedManifests => {
  const manifests: Manifest[] = [];
  for (const document of yaml.parseAllDocuments(source)) {
    if (document.errors.length > 0) return { kind: 'error', message: String(document.errors[0]) };
    const raw = document.toJS();
    if (raw === null || raw === undefined) continue;
    const header = objectSchema.safeParse(raw);
    if (!header.success) return { kind: 'error', message: 'a rendered document is not a named Kubernetes object' };
    manifests.push({ kind: header.data.kind, name: header.data.metadata.name, raw });
  }
  return manifests.length === 0 ? { kind: 'error', message: 'the render holds no objects' } : { kind: 'ok', manifests };
};

const find = (manifests: readonly Manifest[], kind: string, name: string): Manifest | undefined =>
  manifests.find((manifest) => manifest.kind === kind && manifest.name === name);

export const annotationsOf = (manifest: Manifest): Record<string, string> => objectSchema.parse(manifest.raw).metadata.annotations ?? {};

export const configMapData = (manifests: readonly Manifest[], name: string): Record<string, string> | undefined => {
  const manifest = find(manifests, 'ConfigMap', name);
  return manifest === undefined ? undefined : configMapSchema.parse(manifest.raw).data;
};

export const deploymentOf = (manifests: readonly Manifest[], name: string): { replicas: number; template: PodTemplate } | undefined => {
  const manifest = find(manifests, 'Deployment', name);
  if (manifest === undefined) return undefined;
  const { spec } = workloadSchemas.Deployment.parse(manifest.raw);
  return { replicas: spec.replicas ?? 1, template: spec.template };
};

export interface OwnedTemplate {
  readonly owner: string;
  readonly template: PodTemplate;
}

const templateOf = (manifest: Manifest): PodTemplate | undefined => {
  switch (manifest.kind) {
    case 'Deployment': return workloadSchemas.Deployment.parse(manifest.raw).spec.template;
    case 'StatefulSet': return workloadSchemas.StatefulSet.parse(manifest.raw).spec.template;
    case 'Job': return workloadSchemas.Job.parse(manifest.raw).spec.template;
    case 'CronJob': return workloadSchemas.CronJob.parse(manifest.raw).spec.jobTemplate.spec.template;
    default: return undefined;
  }
};

export const podTemplates = (manifests: readonly Manifest[]): OwnedTemplate[] =>
  manifests.flatMap((manifest) => {
    const template = templateOf(manifest);
    return template === undefined ? [] : [{ owner: `${manifest.kind}/${manifest.name}`, template }];
  });

export const containersOf = (template: PodTemplate): Container[] => [...template.spec.initContainers, ...template.spec.containers];

export const hardeningViolations = ({ owner, template }: OwnedTemplate): string[] => {
  const found: string[] = [];
  if (template.spec.securityContext?.runAsNonRoot !== true) found.push(`${owner} does not require a non-root user`);
  if (template.spec.automountServiceAccountToken !== false) found.push(`${owner} mounts a service account token`);
  for (const container of containersOf(template)) {
    const context = container.securityContext;
    if (context?.readOnlyRootFilesystem !== true) found.push(`${owner}/${container.name} has a writable root filesystem`);
    if (context?.allowPrivilegeEscalation !== false) found.push(`${owner}/${container.name} allows privilege escalation`);
    if (!(context?.capabilities?.drop ?? []).includes('ALL')) found.push(`${owner}/${container.name} keeps Linux capabilities`);
  }
  return found;
};

export const plainSecretViolations = (manifests: readonly Manifest[]): string[] => [
  ...manifests.filter((manifest) => manifest.kind === 'Secret').map((manifest) => `Secret/${manifest.name} is rendered into git`),
  ...manifests.filter((manifest) => manifest.kind === 'ConfigMap').flatMap((manifest) =>
    Object.keys(configMapSchema.parse(manifest.raw).data)
      .filter((key) => SECRET_NAME.test(key))
      .map((key) => `ConfigMap/${manifest.name} holds ${key}`)),
  ...podTemplates(manifests).flatMap(({ owner, template }) =>
    containersOf(template).flatMap((container) =>
      container.env
        .filter((variable) => variable.value !== undefined && SECRET_NAME.test(variable.name) && !variable.name.endsWith('_FILE'))
        .map((variable) => `${owner}/${container.name} sets ${variable.name} in plain text`))),
];

export const substitutePlaceholders = (source: string, params: ReadonlyMap<string, string>): string =>
  source.replace(/<([A-Z0-9_]+)>/g, (placeholder, key: string) => params.get(key) ?? placeholder);

export const parseParams = (source: string): { params: Map<string, string>; errors: string[]; duplicates: string[] } => {
  const params = new Map<string, string>();
  const errors: string[] = [];
  const duplicates = new Set<string>();
  source.split('\n').forEach((line, index) => {
    if (line === '') return;
    const separator = line.indexOf('=');
    const key = separator < 0 ? '' : line.slice(0, separator);
    if (!/^[A-Z0-9_]+$/.test(key)) {
      errors.push(`line ${index + 1} is not KEY=value`);
      return;
    }
    if (params.has(key) || duplicates.has(key)) {
      errors.push(`${key} is set more than once (again on line ${index + 1}); keep exactly one value`);
      duplicates.add(key);
      params.delete(key);
      return;
    }
    params.set(key, line.slice(separator + 1));
  });
  return { params, errors, duplicates: [...duplicates] };
};
