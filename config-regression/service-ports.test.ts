import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';

import { expect, it } from 'vitest';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const requireFromKnip = createRequire(require.resolve('knip'));
const yaml = z.object({ parse: z.custom<(source: string) => unknown>((value) => typeof value === 'function') })
  .parse(requireFromKnip('yaml'));

const shortPort = z.union([z.number(), z.string()]);
const serviceSchema = z.object({ ports: z.array(shortPort).default([]) });
const workflowSchema = z.object({
  jobs: z.record(z.string(), z.object({
    services: z.record(z.string(), serviceSchema).default({}),
    env: z.looseObject({ COMPOSE_FILE: z.string().optional() }).default({}),
  })),
});
const composeSchema = z.object({
  services: z.record(z.string(), z.object({
    ports: z.array(z.union([shortPort, z.object({ published: shortPort.optional() })])).default([]),
  })),
});
const root = new URL('../', import.meta.url);

const effectiveWorkflows = (): Map<string, URL> => {
  const files = new Map<string, URL>();
  for (const dir of ['workflows', 'workflows-staged']) {
    const directory = new URL(`../.github/${dir}/`, import.meta.url);
    if (!existsSync(directory)) continue;
    for (const { name } of readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isFile())) {
      if (/\.ya?ml$/.test(name)) files.set(name, new URL(name, directory));
    }
  }
  return files;
};

const inEphemeralRange = (hostPort: string): boolean => {
  const [start, end = start] = hostPort.split('-');
  return Number(start) <= 60999 && Number(end) >= 32768;
};

const hasEphemeralHostPort = (mapping: string | number): boolean => {
  if (typeof mapping === 'number') return false;
  const hostRange = /(?:^|:)(\d+(?:-\d+)?):\d+(?:-\d+)?(?:\/[a-z]+)?$/i.exec(mapping)?.[1];
  return hostRange !== undefined && inEphemeralRange(hostRange);
};

const interpolatePort = (mapping: string, env: Record<string, unknown>): string =>
  mapping.replace(/\$\{([A-Z_][A-Z_0-9]*)(?::-([^}]*))?\}/gu, (_, key: string, fallback?: string) => {
    const value = env[key];
    return typeof value === 'string' && value !== '' ? value : fallback ?? '';
  });

const composeJobs = [
  ['selfhost.yml', 'docker-smoke'],
  ['dr-acceptance.yml', 'dr-acceptance'],
] as const;

it('keeps fixed service host ports out of the Linux ephemeral range', () => {
  const violations: string[] = [];
  const files = effectiveWorkflows();
  expect(files.size).toBeGreaterThan(0);
  for (const [file, path] of files) {
    const { jobs } = workflowSchema.parse(yaml.parse(readFileSync(path, 'utf8')));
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

it.each(composeJobs)('%s keeps %s Compose publications out of the Linux ephemeral range', (file, job) => {
  const workflow = effectiveWorkflows().get(file);
  expect(workflow).toBeDefined();
  if (workflow === undefined) return;
  const { jobs } = workflowSchema.parse(yaml.parse(readFileSync(workflow, 'utf8')));
  const env = jobs[job]?.env;
  if (env?.COMPOSE_FILE === undefined) throw new Error(`${file}: ${job} must declare COMPOSE_FILE`);
  const compose = composeSchema.parse(yaml.parse(readFileSync(new URL(env.COMPOSE_FILE, root), 'utf8')));
  const dotenv = parseEnv(readFileSync(new URL('.env.example', root), 'utf8'));
  const effectiveEnv = { ...dotenv, ...env };
  const violations: string[] = [];
  for (const [service, { ports }] of Object.entries(compose.services)) {
    for (const port of ports) {
      const mapping = typeof port === 'object' ? String(port.published ?? '') : String(port);
      const resolved = interpolatePort(mapping, effectiveEnv);
      expect(resolved, `${env.COMPOSE_FILE}: ${service} has an unresolved port`).not.toContain('$');
      if (typeof port === 'object' ? inEphemeralRange(resolved) : hasEphemeralHostPort(resolved)) {
        violations.push(`${env.COMPOSE_FILE}: ${service} maps ${resolved}`);
      }
    }
  }
  expect(violations).toEqual([]);
});
