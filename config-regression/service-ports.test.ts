import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { expect, it } from 'vitest';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const requireFromKnip = createRequire(require.resolve('knip'));
const yaml = z.object({ parse: z.custom<(source: string) => unknown>((value) => typeof value === 'function') })
  .parse(requireFromKnip('yaml'));

const serviceSchema = z.object({ ports: z.array(z.union([z.number(), z.string()])).default([]) });
const workflowSchema = z.object({
  jobs: z.record(z.string(), z.object({
    services: z.record(z.string(), serviceSchema).default({}),
  })),
});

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

const hasEphemeralHostPort = (mapping: string | number): boolean => {
  if (typeof mapping === 'number') return false;
  const hostRange = /(?:^|:)(\d+)(?:-(\d+))?:\d+(?:-\d+)?(?:\/[a-z]+)?$/i.exec(mapping);
  if (hostRange === null) return false;
  const [, start, end = start] = hostRange;
  return Number(start) <= 60999 && Number(end) >= 32768;
};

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
