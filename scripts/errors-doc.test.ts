import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { EXIT_CODE_BY_ERROR_CODE, HTTP_STATUS_BY_ERROR_CODE, problemType, RETRYABLE_BY_ERROR_CODE } from '@taskoid/contract';
import { ERROR_CODES } from '@taskoid/domain';

const catalogue = readFileSync(new URL('../docs/errors.md', import.meta.url), 'utf8');
const prd = readFileSync(new URL('../docs/PRD.md', import.meta.url), 'utf8');

describe('error taxonomy documentation', () => {
  it('implements exactly the closed PRD table with its HTTP and CLI mappings', () => {
    const table = prd.slice(prd.indexOf('10. **Error taxonomy**'), prd.indexOf('11. **Dry run**'));
    const rows = [...table.matchAll(/^\| `([a-z_]+)` \| (\d+) \| (\d+) \|/gm)];
    expect(rows.map((row) => row[1])).toEqual([...ERROR_CODES]);
    expect(Object.fromEntries(rows.map((row) => [row[1], Number(row[2])]))).toEqual(HTTP_STATUS_BY_ERROR_CODE);
    expect(Object.fromEntries(rows.map((row) => [row[1], Number(row[3])]))).toEqual(EXIT_CODE_BY_ERROR_CODE);
    expect(ERROR_CODES.filter((code) => RETRYABLE_BY_ERROR_CODE[code])).toEqual([
      'idempotency_in_progress', 'rate_limited', 'unavailable',
    ]);
  });

  it('has exactly one dereferenceable type anchor for every error code', () => {
    expect([...catalogue.matchAll(/^## ([a-z_]+)$/gm)].map((match) => match[1])).toEqual([...ERROR_CODES]);
    for (const code of ERROR_CODES) {
      expect(problemType(code)).toBe(`https://github.com/coderoadpl/taskoid/blob/main/docs/errors.md#${code}`);
      const section = catalogue.split(`## ${code}\n`)[1]?.split('\n## ')[0];
      expect(section).toContain(`- HTTP: ${HTTP_STATUS_BY_ERROR_CODE[code]}`);
      expect(section).toContain(`- CLI exit: ${EXIT_CODE_BY_ERROR_CODE[code]}`);
      expect(section).toContain(`- retryable: ${RETRYABLE_BY_ERROR_CODE[code]}`);
      expect(section).toContain('- Znaczenie: ');
    }
  });
});
