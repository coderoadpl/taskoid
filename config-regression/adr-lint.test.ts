import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { lintAdrs } from '../scripts/adr-lint.js';

const decisionsDir = join('docs', 'decisions');
const foundationDir = join('docs', 'foundation');

const FOUNDATION = {
  'docs/foundation/architecture.md': '# Architecture\n\n## Errors\n\ntext\n\n## Errors\n',
  'docs/foundation/decisions/0012-per-origin-cli-profiles.md': '# ADR-0012\n',
  'docs/PRD.md': '# PRD\n',
};

const INDEX = '# Decisions\n\n- [0001](0001-openapi.md)\n';

const adr = ({ status = true, amends = '[errors](../foundation/architecture.md#errors)' } = {}): string =>
  [
    '# ADR-0001: OpenAPI',
    ...(status ? ['Status: Accepted 2026-11-18, M0'] : []),
    ...(amends === '' ? [] : [`Amends: the error envelope —\n${amends}`]),
    '## Context\n\ntext',
  ].join('\n\n');

let base: string;

const plant = (name: string, files: Record<string, string>): string => {
  const root = join(base, name);
  for (const [rel, content] of Object.entries({ ...FOUNDATION, ...files })) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
};

const lint = (repoRoot: string): string[] => lintAdrs({ repoRoot, decisionsDir, foundationDir });

const lintPlanted = (name: string, adrText: string, index = INDEX): string[] =>
  lint(plant(name, { 'docs/decisions/0001-openapi.md': adrText, 'docs/decisions/README.md': index }));

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'adr-lint-probe-'));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('Taskoid ADR gate still rejects violations', () => {
  it('accepts an indexed ADR with a Status line and an Amends link into docs/foundation', () => {
    expect(lintPlanted('clean', adr())).toEqual([]);
  });

  it('accepts an Amends link to a foundation ADR and to a repeated heading anchor', () => {
    const amends =
      '[ADR-0012](../foundation/decisions/0012-per-origin-cli-profiles.md) and ' +
      '[errors again](../foundation/architecture.md#errors-1)';
    expect(lintPlanted('foundation-adr', adr({ amends }))).toEqual([]);
  });

  it('rejects an ADR without a Status line', () => {
    const problems = lintPlanted('no-status', adr({ status: false }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('no "Status: …" line');
  });

  it('rejects an ADR without an Amends line', () => {
    const problems = lintPlanted('no-amends', adr({ amends: '' }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('no "Amends: …" line');
  });

  it('rejects an Amends line that names the rule without a link', () => {
    const problems = lintPlanted('no-link', adr({ amends: 'architecture.md §Errors' }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('names no link');
  });

  it('rejects an Amends link that resolves outside docs/foundation', () => {
    const problems = lintPlanted('outside', adr({ amends: '[PRD](../PRD.md)' }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('does not point into docs/foundation/');
  });

  it('rejects an absolute URL even when it names the foundation', () => {
    const amends = '[upstream](https://github.com/chomamateusz/agentproofarch/blob/main/docs/architecture.md)';
    const problems = lintPlanted('url', adr({ amends }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('does not point into docs/foundation/');
  });

  it('rejects an Amends link to a missing foundation file', () => {
    const problems = lintPlanted('missing-file', adr({ amends: '[gone](../foundation/gone.md)' }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('points at a missing file');
  });

  it('rejects an Amends link whose heading anchor does not exist', () => {
    const amends = '[errs](../foundation/architecture.md#error-envelope)';
    const problems = lintPlanted('bad-anchor', adr({ amends }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('heading anchor the target does not have');
  });

  it('ignores Status and Amends lines inside a fenced code block', () => {
    const fenced = '# ADR-0001\n\n```text\nStatus: Accepted\n\nAmends: [e](../foundation/architecture.md)\n```\n';
    const problems = lintPlanted('fenced', fenced);
    expect(problems).toHaveLength(2);
  });

  it('rejects an ADR missing from the index', () => {
    const problems = lintPlanted('unindexed', adr(), '# Decisions\n');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('is not linked from docs/decisions/README.md');
  });

  it('rejects a missing index', () => {
    const root = plant('no-index', { 'docs/decisions/0001-openapi.md': adr() });
    const problems = lint(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('README.md is missing');
  });

  it('rejects a misnamed ADR file and a reused ADR number', () => {
    const root = plant('names', {
      'docs/decisions/0001-openapi.md': adr(),
      'docs/decisions/0001-again.md': adr(),
      'docs/decisions/OpenAPI.md': adr(),
      'docs/decisions/README.md': `${INDEX}- [again](0001-again.md)\n- [x](OpenAPI.md)\n`,
    });
    const problems = lint(root);
    expect(problems.some((p) => p.includes('follow NNNN-kebab-title.md'))).toBe(true);
    expect(problems.some((p) => p.includes('ADR number 0001 is used by'))).toBe(true);
  });

  it('rejects a missing decisions directory', () => {
    const problems = lint(plant('no-decisions', {}));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('docs/decisions/ is missing');
  });

  it('structural: doc-lint runs the ADR gate over docs/decisions against docs/foundation', () => {
    const docLint = readFileSync(join(import.meta.dirname, '..', 'scripts', 'doc-lint.ts'), 'utf8');
    expect(docLint).toContain('...lintAdrs({');
    expect(docLint).toContain("decisionsDir: join('docs', 'decisions')");
    expect(docLint).toContain("foundationDir: join('docs', 'foundation')");
  });
});
