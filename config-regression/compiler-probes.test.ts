import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import ts from 'typescript';
import { expect, it } from 'vitest';

import { compilerProbes } from './compiler-probes.js';

const root = join(import.meta.dirname, '..');

it('serializes every probe consumer and no unrelated test files', () => {
  const consumers = globSync('**/*.{test,spec}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}', {
    cwd: root,
    exclude: ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/coverage/**'],
  }).filter((file) => {
    const text = readFileSync(join(root, file), 'utf8');
    if (!/(?:probe-process|typecheck-probe)/.test(text)) return false;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    return source.statements.some((statement) =>
      ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) &&
      /\/(?:probe-process|typecheck-probe)\.[cm]?[jt]s$/.test(statement.moduleSpecifier.text),
    );
  });
  expect([...compilerProbes].sort()).toEqual(consumers.sort());
});
