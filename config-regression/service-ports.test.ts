import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const requireFromKnip = createRequire(require.resolve('knip'));
const yaml = z.object({ parse: z.custom<(source: string) => unknown>((value) => typeof value === 'function') })
  .parse(requireFromKnip('yaml'));

const shortPort = z.union([z.number(), z.string()]);
const envSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]).transform(String)).default({});
const serviceSchema = z.object({ ports: z.array(shortPort).default([]) });
const stepSchema = z.object({ run: z.string().optional(), env: envSchema });
const workflowSchema = z.object({
  env: envSchema,
  jobs: z.record(z.string(), z.object({
    services: z.record(z.string(), serviceSchema).default({}),
    env: envSchema,
    steps: z.array(stepSchema).default([]),
  })),
});
type Workflow = z.infer<typeof workflowSchema>;
const composeSchema = z.object({
  services: z.record(z.string(), z.object({
    ports: z.array(z.union([shortPort, z.object({ published: shortPort.optional() })])).default([]),
  })),
});
const root = new URL('../', import.meta.url);
const dotenv = parseEnv(readFileSync(new URL('.env.example', root), 'utf8'));

const workflowsIn = (dir: string): Map<string, URL> => {
  const directory = new URL(`../.github/${dir}/`, import.meta.url);
  if (!existsSync(directory)) return new Map();
  return new Map(readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .map(({ name }) => [name, new URL(name, directory)]));
};

const effectiveWorkflows = (): Map<string, URL> =>
  new Map([...workflowsIn('workflows'), ...workflowsIn('workflows-staged')]);

const parseWorkflow = (source: string): Workflow => workflowSchema.parse(yaml.parse(source));

const inEphemeralRange = (hostPort: string): boolean => {
  const [start, end = start] = hostPort.split('-');
  return Number(start) <= 60999 && Number(end) >= 32768;
};

const hasEphemeralHostPort = (mapping: string | number): boolean => {
  if (typeof mapping === 'number') return false;
  const hostRange = /(?:^|:)(\d+(?:-\d+)?):\d+(?:-\d+)?(?:\/[a-z]+)?$/i.exec(mapping)?.[1];
  return hostRange !== undefined && inEphemeralRange(hostRange);
};

const interpolatePort = (mapping: string, env: Record<string, string | undefined>): string =>
  mapping.replace(/\$\{([A-Z_][A-Z_0-9]*)(?::-([^}]*))?\}/gu, (_, key: string, fallback?: string) => {
    const value = env[key];
    return value !== undefined && value !== '' ? value : fallback ?? '';
  });

const COMPOSE_RUN = /\bdocker[ -]compose\b/;
const COMPOSE_FILE_FLAG = /(?:-f|--file)[ =]+["']?([^\s"']+)/g;
const LOOPBACK_PORT = /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d+)\b/g;

const composeJobs = (workflow: Workflow): string[] =>
  Object.entries(workflow.jobs)
    .filter(([, { steps }]) => steps.some(({ run }) => run !== undefined && COMPOSE_RUN.test(run)))
    .map(([job]) => job);

const composeViolations = (file: string, workflow: Workflow, job: string): string[] => {
  const { env: jobEnv, steps } = workflow.jobs[job] ?? { env: {}, steps: [] };
  const violations: string[] = [];
  for (const step of steps) {
    if (step.run === undefined || !COMPOSE_RUN.test(step.run)) continue;
    const env = { ...dotenv, ...workflow.env, ...jobEnv, ...step.env };
    const composeFiles = [
      ...[...step.run.matchAll(COMPOSE_FILE_FLAG)].flatMap(([, path]) => path ?? []),
      ...(env['COMPOSE_FILE']?.split(':') ?? []),
    ].filter((path) => path !== '');
    if (composeFiles.length === 0) violations.push(`${file}: ${job} runs Compose without -f or COMPOSE_FILE`);
    for (const composeFile of new Set(composeFiles)) {
      const compose = composeSchema.parse(yaml.parse(readFileSync(new URL(composeFile, root), 'utf8')));
      for (const [service, { ports }] of Object.entries(compose.services)) {
        for (const port of ports) {
          const resolved = interpolatePort(typeof port === 'object' ? String(port.published ?? '') : String(port), env);
          if (resolved.includes('$')) violations.push(`${file}: ${job} leaves ${composeFile} ${service} unresolved`);
          else if (typeof port === 'object' ? inEphemeralRange(resolved) : hasEphemeralHostPort(resolved)) {
            violations.push(`${file}: ${job} publishes ${composeFile} ${service} on ${resolved}`);
          }
        }
      }
    }
  }
  const texts = [
    ...Object.values(workflow.env),
    ...Object.values(jobEnv),
    ...steps.flatMap(({ run, env }) => [run ?? '', ...Object.values(env)]),
  ];
  for (const text of texts) {
    for (const [probe, port = ''] of text.matchAll(LOOPBACK_PORT)) {
      if (inEphemeralRange(port)) violations.push(`${file}: ${job} probes ${probe}`);
    }
  }
  return [...new Set(violations)];
};

const effectiveComposeJobs = (): [string, string][] =>
  [...effectiveWorkflows()].flatMap(([file, path]) =>
    composeJobs(parseWorkflow(readFileSync(path, 'utf8'))).map((job): [string, string] => [file, job]));

it('keeps fixed service host ports out of the Linux ephemeral range', () => {
  const violations: string[] = [];
  const files = effectiveWorkflows();
  expect(files.size).toBeGreaterThan(0);
  for (const [file, path] of files) {
    const { jobs } = parseWorkflow(readFileSync(path, 'utf8'));
    for (const [job, { services }] of Object.entries(jobs)) {
      for (const [service, { ports }] of Object.entries(services)) {
        for (const mapping of ports.filter(hasEphemeralHostPort)) {
          violations.push(`${file}: ${job}.${service} maps ${String(mapping)}`);
        }
      }
    }
  }
  expect(violations).toEqual([]);
});

it('finds every workflow job that boots a Compose stack', () => {
  expect(effectiveComposeJobs()).toEqual(expect.arrayContaining([
    ['selfhost.yml', 'docker-smoke'],
    ['dr-acceptance.yml', 'dr-acceptance'],
  ]));
});

it.each(effectiveComposeJobs())('%s keeps %s Compose publications and probes out of the Linux ephemeral range', (file, job) => {
  const workflow = effectiveWorkflows().get(file);
  if (workflow === undefined) throw new Error(`${file} disappeared`);
  expect(composeViolations(file, parseWorkflow(readFileSync(workflow, 'utf8')), job)).toEqual([]);
});

it('leaves no staged workflow identical to the live one it would replace', () => {
  const live = workflowsIn('workflows');
  const stale = [...workflowsIn('workflows-staged')]
    .filter(([name, path]) => {
      const promoted = live.get(name);
      return promoted !== undefined && readFileSync(promoted, 'utf8') === readFileSync(path, 'utf8');
    })
    .map(([name]) => name);
  expect(stale).toEqual([]);
});

describe('the Compose guard on a violating workflow', () => {
  const steps = (probe: string) => [
    { run: 'cp .env.example .env' },
    { run: 'docker compose -f docker-compose.prod.yml up -d --build' },
    { run: `curl -fsS ${probe}/api/health/ready` },
  ];

  it('flags the default app port and a fixed loopback probe', () => {
    const workflow = parseWorkflow(JSON.stringify({ jobs: { smoke: { steps: steps('http://localhost:46317') } } }));
    expect(composeJobs(workflow)).toEqual(['smoke']);
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual([
      'fixture.yml: smoke publishes docker-compose.prod.yml app on 46317:46317',
      'fixture.yml: smoke probes localhost:46317',
    ]);
  });

  it('accepts APP_PORT below the range with a probe derived from it', () => {
    const workflow = parseWorkflow(JSON.stringify({
      env: { APP_PORT: 29317 },
      jobs: { smoke: { steps: steps('"http://localhost:$APP_PORT"') } },
    }));
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual([]);
  });

  it('flags a Compose run that names no file', () => {
    const workflow = parseWorkflow(JSON.stringify({ jobs: { smoke: { steps: [{ run: 'docker compose up -d' }] } } }));
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual([
      'fixture.yml: smoke runs Compose without -f or COMPOSE_FILE',
    ]);
  });
});
