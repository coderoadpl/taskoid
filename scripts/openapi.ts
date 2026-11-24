import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { serializeOpenApiDocument } from '@taskoid/contract';

import pkg from '../package.json' with { type: 'json' };

const { values } = parseArgs({ options: { check: { type: 'boolean' }, file: { type: 'string' } } });
const file = values.file ?? resolve(import.meta.dirname, '../packages/contract/openapi.json');
const generated = serializeOpenApiDocument(pkg.version);
if (values.check) {
  if (!existsSync(file) || readFileSync(file, 'utf8') !== generated) {
    throw new Error('OpenAPI document drift: run pnpm run openapi:generate');
  }
  console.log('OpenAPI drift check passed');
} else {
  writeFileSync(file, generated);
  console.log('OpenAPI document generated');
}
