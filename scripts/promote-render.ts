import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

// Use the same installed YAML parser as the other local manifest tools.
const requireFromKnip = createRequire(createRequire(import.meta.url).resolve('knip'));
const yaml = z.object({
  parseAllDocuments: z.custom<(source: string) => { errors: unknown[]; toJS: () => unknown }[]>((value) => typeof value === 'function'),
  stringify: z.custom<(value: unknown, options: { compat: string }) => string>((value) => typeof value === 'function'),
}).parse(requireFromKnip('yaml'));

export const renderPromotion = (source: string, parameters: string, digest: string, sha: string, revision?: string): string => {
  const values = new Map(parameters.trim().split('\n').filter(Boolean).map((line) => {
    const split = line.indexOf('=');
    if (split < 1) throw new Error('promote: invalid parameter line');
    return [line.slice(0, split), line.slice(split + 1)] as const;
  }));
  values.set('APP_DIGEST', digest);
  values.set('RELEASE_SHA', sha);
  if (revision !== undefined) values.set('CONFIG_REVISION', revision);

  const substitute = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(/<([A-Z0-9_]+)>/g, (placeholder: string, key: string) => values.get(key) ?? placeholder);
    if (Array.isArray(value)) return value.map(substitute);
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [
      key,
      key === 'port' && child === '<DATABASE_PORT>'
        ? z.coerce.number().int().min(1).max(65535).parse(values.get('DATABASE_PORT'))
        : substitute(child),
    ]));
    return value;
  };

  return yaml.parseAllDocuments(source).map((document) => {
    if (document.errors.length > 0) throw new Error('promote: rendered YAML is invalid');
    const object = z.looseObject({ apiVersion: z.string(), kind: z.string(), metadata: z.looseObject({ name: z.string() }) }).parse(document.toJS());
    if (object.kind === 'Secret') throw new Error('promote: rendered output holds a Secret object');
    // Substitute parsed scalar values, then serialize. Numeric and boolean-looking
    // strings stay strings, and parameter text cannot become YAML structure.
    const output = yaml.stringify(substitute(object), { compat: 'yaml-1.1' });
    const checked = yaml.parseAllDocuments(output);
    if (checked.length !== 1 || checked.some((item) => item.errors.length > 0)) throw new Error('promote: substituted YAML is invalid');
    return `---\n${output}`;
  }).join('');
};

if (process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [input, parameters, digest, sha, revision] = z.tuple([z.string(), z.string(), z.string(), z.string(), z.string().optional()]).parse(process.argv.slice(2));
  process.stdout.write(renderPromotion(readFileSync(input, 'utf8'), readFileSync(parameters, 'utf8'), digest, sha, revision));
}
