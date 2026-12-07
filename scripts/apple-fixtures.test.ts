import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HTTP_STATUS_BY_ERROR_CODE, RETRYABLE_BY_ERROR_CODE } from '@taskoid/contract';
import { ERROR_CODES } from '@taskoid/domain';
import { syncAmbiguousDenial, syncRetryable, syncWorkspaceAccessLost } from '../packages/client/src/sync.js';
import { SWIFT_OPERATION_IDS } from './openapi-swift.js';

const tests = new URL('../apple/TaskoidKit/Tests/', import.meta.url);
const apiFixtures = new URL('TaskoidAPITests/Fixtures/', tests);
const syncFixtures = new URL('TaskoidSyncTests/Fixtures/', tests);

const pin = (directory: URL, name: string, value: unknown) => {
  const path = new URL(name, directory);
  const json = `${JSON.stringify(value, null, 2)}\n`;
  if (process.env['TASKOID_APPLE_FIXTURES'] === 'update') {
    mkdirSync(directory, { recursive: true });
    writeFileSync(path, json);
  } else {
    expect(readFileSync(path, 'utf8'), `Drift in ${name}; run pnpm run apple:fixtures:update`).toBe(json);
  }
};

describe('Swift fixture corpus', () => {
  it('covers exactly the allow-listed OpenAPI operations', () => {
    const names = readdirSync(apiFixtures).filter((name) => name !== 'error-codes.json');
    const operations = names.map((name) => {
      const match = /^(\w+)(?:--[a-z0-9-]+)?\.json$/.exec(name);
      if (!match?.[1]) throw new Error(`Invalid fixture name: ${name}`);
      return match[1];
    });
    expect([...new Set(operations)].sort()).toEqual([...SWIFT_OPERATION_IDS].sort());
    for (const id of SWIFT_OPERATION_IDS) expect(names).toContain(`${id}.json`);
  });

  it('pins the codes and statuses of every problem', () => {
    pin(apiFixtures, 'error-codes.json', ERROR_CODES.map((code) => ({ code, status: HTTP_STATUS_BY_ERROR_CODE[code] })));
  });

  it('pins the sync code lists', () => {
    for (const code of ERROR_CODES.filter((code) => RETRYABLE_BY_ERROR_CODE[code])) expect(syncRetryable.has(code)).toBe(true);
    pin(syncFixtures, 'sync-codes.json', {
      retryable: [...syncRetryable].sort(),
      accessLost: [...syncWorkspaceAccessLost].sort(),
      ambiguousDenial: [...syncAmbiguousDenial].sort(),
    });
  });
});
