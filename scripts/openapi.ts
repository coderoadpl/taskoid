import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { serializeOpenApiDocument } from '@taskoid/contract';

import pkg from '../package.json' with { type: 'json' };
import { serializeSwiftDocument } from './openapi-swift.js';

const { values } = parseArgs({
  options: { check: { type: 'boolean' }, file: { type: 'string' }, 'swift-file': { type: 'string' } },
});
const file = values.file ?? resolve(import.meta.dirname, '../packages/contract/openapi.json');
const swiftFile = values['swift-file'] ?? resolve(import.meta.dirname, '../apple/TaskoidKit/Sources/TaskoidAPI/openapi.json');
const generated = serializeOpenApiDocument(pkg.version);
const outputs = [
  { label: 'OpenAPI document', path: file, content: generated },
  { label: 'Swift-facing OpenAPI document', path: swiftFile, content: serializeSwiftDocument(generated) },
];
if (values.check) {
  const drifted = outputs.filter(({ path, content }) => !existsSync(path) || readFileSync(path, 'utf8') !== content);
  if (drifted.length > 0) {
    throw new Error(`${drifted.map(({ label, path }) => `${label} drift (${path})`).join('; ')}: run pnpm run openapi:generate`);
  }
  console.log('OpenAPI drift check passed');
} else {
  for (const { path, content } of outputs) writeFileSync(path, content);
  console.log('OpenAPI documents generated');
}
