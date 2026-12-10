import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import {
  APACHE_ROOT_WORKSPACES,
  describeViolation,
  licenseViolations,
  type ClosureReader,
  type PackageManifest,
} from './license-policy.js';

const APACHE_PACKAGES_DIR = 'packages';
const APACHE_LICENSE = 'Apache-2.0';
const APACHE_LICENSE_HEADING = /Apache License\s+Version 2\.0, January 2004/;

const dependencyMap = z.record(z.string(), z.string()).optional();
const licenseEntry = z.object({ type: z.string() });
const manifestSchema = z.object({
  name: z.string(),
  version: z.string().optional(),
  license: z.union([z.string(), licenseEntry]).optional(),
  licenses: z.array(licenseEntry).optional(),
  dependencies: dependencyMap,
  optionalDependencies: dependencyMap,
  peerDependencies: dependencyMap,
  peerDependenciesMeta: z.record(z.string(), z.object({ optional: z.boolean().optional() })).optional(),
});

const readManifest = (packageDir: string): PackageManifest =>
  manifestSchema.parse(JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')));

const resolveFrom = (fromDir: string, dependency: string): string | null => {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, 'node_modules', dependency);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
};

const fsReader: ClosureReader = { manifestAt: readManifest, resolve: resolveFrom };

const { values } = parseArgs({ options: { root: { type: 'string' } } });
const repoRoot = resolve(values.root ?? join(import.meta.dirname, '..'));
const packagesRoot = join(repoRoot, APACHE_PACKAGES_DIR);

const packageDirs = readdirSync(packagesRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(packagesRoot, entry.name, 'package.json')))
  .map((entry) => join(packagesRoot, entry.name));
for (const workspace of APACHE_ROOT_WORKSPACES) {
  const dir = join(repoRoot, workspace);
  if (values.root === undefined || existsSync(dir)) packageDirs.push(dir);
}

const problems: string[] = [];
let checkedPackages = 0;

for (const packageDir of packageDirs) {
  const rel = relative(repoRoot, packageDir);
  if (!existsSync(join(packageDir, 'package.json'))) {
    problems.push(`${rel}: missing package.json for an Apache workspace.`);
    continue;
  }
  const manifest = readManifest(packageDir);
  if (manifest.license !== APACHE_LICENSE) {
    problems.push(`${rel}: package.json license must be "${APACHE_LICENSE}" (PRD §11.1).`);
  }
  const licenseFile = join(packageDir, 'LICENSE');
  if (!existsSync(licenseFile) || !APACHE_LICENSE_HEADING.test(readFileSync(licenseFile, 'utf8'))) {
    problems.push(`${rel}: LICENSE must hold the Apache License 2.0 text.`);
  }
  for (const violation of licenseViolations(realpathSync(packageDir), fsReader)) {
    problems.push(`${rel}: ${describeViolation(violation)}`);
  }
  checkedPackages += 1;
}

if (checkedPackages === 0) problems.push(`no Apache packages found under ${APACHE_PACKAGES_DIR}/`);

if (problems.length > 0) {
  process.stderr.write(`license-check: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join('\n')}\n`);
  process.exit(1);
}
process.stdout.write(
  `license-check: OK — ${checkedPackages} Apache package(s), every production dependency on the allow-list.\n`,
);
