import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { isLicenseAllowed } from './license-policy.js';

export interface SwiftPinPolicy {
  readonly location: string;
  readonly license: string;
}

const SWIFT_PACKAGE_DIRS: readonly string[] = ['apple/TaskoidKit', 'apple/Tools'];

const SWIFT_PIN_LICENSES: Readonly<Record<string, SwiftPinPolicy>> = {
  aexml: { location: 'https://github.com/tadija/AEXML.git', license: 'MIT' },
  jsonutilities: { location: 'https://github.com/yonaskolb/JSONUtilities.git', license: 'MIT' },
  pathkit: { location: 'https://github.com/kylef/PathKit.git', license: 'BSD-2-Clause' },
  rainbow: { location: 'https://github.com/onevcat/Rainbow.git', license: 'MIT' },
  spectre: { location: 'https://github.com/kylef/Spectre.git', license: 'BSD-2-Clause' },
  swiftcli: { location: 'https://github.com/jakeheis/SwiftCLI.git', license: 'MIT' },
  version: { location: 'https://github.com/mxcl/Version', license: 'Apache-2.0' },
  'xcode-project-format': { location: 'https://github.com/apple/xcode-project-format.git', license: 'Apache-2.0' },
  xcodegen: { location: 'https://github.com/yonaskolb/XcodeGen.git', license: 'MIT' },
  xcodeproj: { location: 'https://github.com/tuist/XcodeProj.git', license: 'MIT' },
  yams: { location: 'https://github.com/jpsim/Yams.git', license: 'MIT' },
};

const APACHE_LICENSE_HEADING = /Apache License\s+Version 2\.0, January 2004/;

const pinSchema = z.object({
  identity: z.string(),
  kind: z.string(),
  location: z.string(),
  state: z.object({ revision: z.string(), version: z.string().optional() }),
});

const resolvedSchema = z.object({
  version: z.union([z.literal(2), z.literal(3)]),
  pins: z.array(pinSchema),
});

export type SwiftPin = z.infer<typeof pinSchema>;

export const parsePackageResolved = (text: string): readonly SwiftPin[] =>
  resolvedSchema.parse(JSON.parse(text)).pins;

export const declaresDependencies = (packageSwift: string): boolean => /\.package\s*\(/.test(packageSwift);

const PACKAGE_URL = /\.package\s*\(\s*(?:name\s*:\s*"[^"]*"\s*,\s*)?url\s*:\s*"([^"]+)"/g;

const identityOf = (url: string): string =>
  (url.replace(/\/+$/, '').split('/').at(-1) ?? url).replace(/\.git$/, '').toLowerCase();

export const declaredIdentities = (packageSwift: string): readonly string[] =>
  [...packageSwift.matchAll(PACKAGE_URL)].map((match) => identityOf(match[1] ?? ''));

export const unpinnedDeclarations = (
  packageDir: string,
  packageSwift: string,
  pins: readonly SwiftPin[],
): string[] => {
  const pinned = new Set(pins.map((pin) => pin.identity));
  const problems = declaredIdentities(packageSwift)
    .filter((identity) => !pinned.has(identity))
    .map((identity) => `${packageDir}: declares ${identity}, which Package.resolved does not pin.`);
  if (/\.package\s*\(\s*(?:name\s*:\s*"[^"]*"\s*,\s*)?path\s*:/.test(packageSwift)) {
    problems.push(`${packageDir}: declares a path dependency; only remote source-control dependencies are allowed.`);
  }
  return problems;
};

export const pinProblems = (
  packageDir: string,
  pins: readonly SwiftPin[],
  policies: Readonly<Record<string, SwiftPinPolicy>> = SWIFT_PIN_LICENSES,
): string[] =>
  pins.flatMap((pin) => {
    const where = `${packageDir}: ${pin.identity}`;
    const policy = policies[pin.identity];
    if (policy === undefined) {
      return [`${where} has no licence entry in SWIFT_PIN_LICENSES (scripts/apple-license-check.ts).`];
    }
    const problems: string[] = [];
    if (pin.kind !== 'remoteSourceControl') problems.push(`${where} is a ${pin.kind} pin; only remoteSourceControl is allowed.`);
    if (pin.location !== policy.location) {
      problems.push(`${where} resolves from ${pin.location}, but its licence entry is for ${policy.location}.`);
    }
    if (pin.state.version === undefined) problems.push(`${where} is pinned to a branch or revision, not a tagged version.`);
    if (!isLicenseAllowed(policy.license)) problems.push(`${where} is ${policy.license}, which is not on the allow-list.`);
    return problems;
  });

interface AppleLicenseReport {
  readonly problems: readonly string[];
  readonly packages: number;
  readonly pins: number;
}

export const checkAppleLicenses = (
  repoRoot: string,
  packageDirs: readonly string[] = SWIFT_PACKAGE_DIRS,
  policies: Readonly<Record<string, SwiftPinPolicy>> = SWIFT_PIN_LICENSES,
): AppleLicenseReport => {
  const problems: string[] = [];
  const seen = new Set<string>();
  let pinCount = 0;

  const licenseFile = join(repoRoot, 'apple', 'LICENSE');
  if (!existsSync(licenseFile) || !APACHE_LICENSE_HEADING.test(readFileSync(licenseFile, 'utf8'))) {
    problems.push('apple/LICENSE must hold the Apache License 2.0 text (PRD §13.1).');
  }

  for (const packageDir of packageDirs) {
    const manifest = join(repoRoot, packageDir, 'Package.swift');
    if (!existsSync(manifest)) {
      problems.push(`${packageDir}: Package.swift is missing.`);
      continue;
    }
    const packageSwift = readFileSync(manifest, 'utf8');
    const resolvedFile = join(repoRoot, packageDir, 'Package.resolved');
    if (!existsSync(resolvedFile)) {
      if (declaresDependencies(packageSwift)) {
        problems.push(`${packageDir}: declares dependencies but Package.resolved is not committed.`);
      }
      continue;
    }
    const parsed = resolvedSchema.safeParse(JSON.parse(readFileSync(resolvedFile, 'utf8')));
    if (!parsed.success) {
      problems.push(`${packageDir}: Package.resolved is not a version 2 or 3 pin file.`);
      continue;
    }
    for (const pin of parsed.data.pins) seen.add(pin.identity);
    pinCount += parsed.data.pins.length;
    problems.push(...unpinnedDeclarations(packageDir, packageSwift, parsed.data.pins));
    problems.push(...pinProblems(packageDir, parsed.data.pins, policies));
  }

  for (const identity of Object.keys(policies)) {
    if (!seen.has(identity)) problems.push(`SWIFT_PIN_LICENSES lists ${identity}, which no Package.resolved pins.`);
  }

  return { problems, packages: packageDirs.length, pins: pinCount };
};

const runCli = (): void => {
  const repoRoot = resolve(import.meta.dirname, '..');
  const report = checkAppleLicenses(repoRoot);
  if (report.problems.length > 0) {
    process.stderr.write(
      `apple-license-check: ${String(report.problems.length)} problem(s)\n${report.problems.map((p) => `  ${p}`).join('\n')}\n`,
    );
    process.exit(1);
  }
  process.stdout.write(
    `apple-license-check: OK — ${String(report.packages)} Swift package(s), ${String(report.pins)} pin(s), every pin on the allow-list.\n`,
  );
};

const entryPath = process.argv[1];
if (entryPath !== undefined && realpathSync(entryPath) === realpathSync(fileURLToPath(import.meta.url))) {
  runCli();
}
