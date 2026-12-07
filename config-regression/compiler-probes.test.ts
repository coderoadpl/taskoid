import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import ts from 'typescript';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { compilerProbes } from './compiler-probes.js';

const root = join(import.meta.dirname, '..');
const packageJsonSchema = z.object({ scripts: z.record(z.string(), z.string()) });

const parseVitestProjectNames = (): string[] => {
  const source = ts.createSourceFile('vitest.config.ts', readFileSync(join(root, 'vitest.config.ts'), 'utf8'), ts.ScriptTarget.Latest);
  const names: string[] = [];
  const collectNames = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'name' && ts.isStringLiteral(node.initializer)) {
      if (node.initializer.text !== 'integration') names.push(node.initializer.text);
    }
    ts.forEachChild(node, collectNames);
  };
  const findProjects = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'projects') {
      collectNames(node.initializer);
      return;
    }
    ts.forEachChild(node, findProjects);
  };
  findProjects(source);
  return [...new Set(names)].sort();
};

const projectFlags = (script: string): string[] =>
  [...script.matchAll(/--project(?:=|\s+)([^\s]+)/g)].map((match) => match[1] ?? '').filter(Boolean);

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

it('covers every non-integration Vitest project across test:coverage, test, and test:probes', () => {
  const { scripts } = packageJsonSchema.parse(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')));
  const check = scripts['check'] ?? '';
  const testScript = scripts['test'] ?? '';
  const coverageScript = scripts['test:coverage'] ?? '';
  const probesScript = scripts['test:probes'] ?? '';

  expect(check).toContain('pnpm run test:coverage');
  expect(check).toContain('pnpm run test:probes');
  expect(testScript).toContain('pnpm run test:probes');

  const expectedProjects = parseVitestProjectNames();
  const coverageProjects = projectFlags(coverageScript);
  const testProjects = projectFlags(testScript);
  const probesProjects = projectFlags(probesScript);

  expect(coverageProjects.filter((name) => probesProjects.includes(name))).toEqual([]);
  expect(testProjects.filter((name) => probesProjects.includes(name))).toEqual([]);
  expect([...new Set([...coverageProjects, ...probesProjects])].sort()).toEqual(expectedProjects);
  expect([...new Set([...testProjects, ...probesProjects])].sort()).toEqual(expectedProjects);
});
