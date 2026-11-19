import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

import {
  nextSteps,
  nextVersion,
  releaseBumpArgument,
  VERSIONED_MANIFESTS,
  withReleaseHeading,
  withVersion,
} from './release-plan.js';

const bumpSchema = z.enum(['major', 'minor', 'patch']);
const parsed = bumpSchema.safeParse(releaseBumpArgument(process.argv.slice(2)));
if (!parsed.success) {
  process.stderr.write('usage: pnpm run release -- <major|minor|patch>\n');
  process.exit(2);
}

const status = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' });
if (status.length > 0) {
  process.stderr.write('release must be cut from a clean tree\n');
  process.exit(1);
}

const repoDir = resolve(import.meta.dirname, '..');
const manifestPath = resolve(repoDir, 'package.json');
const changelogPath = resolve(repoDir, 'CHANGELOG.md');
const manifestText = readFileSync(manifestPath, 'utf8');
const manifest = z.object({ version: z.string() }).parse(JSON.parse(manifestText));
const next = nextVersion(manifest.version, parsed.data);

for (const rel of VERSIONED_MANIFESTS) {
  const path = resolve(repoDir, rel);
  writeFileSync(path, withVersion(readFileSync(path, 'utf8'), next));
}

const changelogText = readFileSync(changelogPath, 'utf8');
const isoDate = new Date().toISOString().slice(0, 10);
writeFileSync(changelogPath, withReleaseHeading(changelogText, next, isoDate));

process.stdout.write(nextSteps(next));
