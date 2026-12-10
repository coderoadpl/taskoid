import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { isLicenseAllowed } from './license-policy.js';

export interface SwiftPinPolicy {
  readonly location: string | readonly string[];
  readonly license: string;
}

const SWIFT_PACKAGE_DIRS: readonly string[] = ['apple/TaskoidKit', 'apple/Tools'];

const SWIFT_PIN_LICENSES: Readonly<Record<string, SwiftPinPolicy>> = {
  aexml: { location: 'https://github.com/tadija/AEXML.git', license: 'MIT' },
  'grdb.swift': { location: 'https://github.com/groue/GRDB.swift', license: 'MIT' },
  jsonutilities: { location: 'https://github.com/yonaskolb/JSONUtilities.git', license: 'MIT' },
  openapikit: { location: 'https://github.com/mattpolzin/OpenAPIKit', license: 'MIT' },
  pathkit: { location: 'https://github.com/kylef/PathKit.git', license: 'BSD-2-Clause' },
  rainbow: { location: 'https://github.com/onevcat/Rainbow.git', license: 'MIT' },
  spectre: { location: 'https://github.com/kylef/Spectre.git', license: 'BSD-2-Clause' },
  'swift-algorithms': { location: 'https://github.com/apple/swift-algorithms', license: 'Apache-2.0' },
  'swift-argument-parser': { location: 'https://github.com/apple/swift-argument-parser', license: 'Apache-2.0' },
  'swift-collections': { location: 'https://github.com/apple/swift-collections', license: 'Apache-2.0' },
  'swift-http-types': { location: 'https://github.com/apple/swift-http-types', license: 'Apache-2.0' },
  'swift-numerics': { location: 'https://github.com/apple/swift-numerics.git', license: 'Apache-2.0' },
  'swift-openapi-generator': { location: 'https://github.com/apple/swift-openapi-generator', license: 'Apache-2.0' },
  'swift-openapi-runtime': { location: 'https://github.com/apple/swift-openapi-runtime', license: 'Apache-2.0' },
  'swift-openapi-urlsession': { location: 'https://github.com/apple/swift-openapi-urlsession', license: 'Apache-2.0' },
  swiftcli: { location: 'https://github.com/jakeheis/SwiftCLI.git', license: 'MIT' },
  version: { location: 'https://github.com/mxcl/Version', license: 'Apache-2.0' },
  'xcode-project-format': { location: 'https://github.com/apple/xcode-project-format.git', license: 'Apache-2.0' },
  xcodegen: { location: 'https://github.com/yonaskolb/XcodeGen.git', license: 'MIT' },
  xcodeproj: { location: 'https://github.com/tuist/XcodeProj.git', license: 'MIT' },
  yams: { location: ['https://github.com/jpsim/Yams.git', 'https://github.com/jpsim/Yams'], license: 'MIT' },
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

const blockCommentEnd = (swift: string, start: number): number => {
  let depth = 0;
  let i = start;
  while (i < swift.length) {
    const pair = swift.slice(i, i + 2);
    if (pair === '/*') {
      depth += 1;
      i += 2;
    } else if (pair === '*/') {
      depth -= 1;
      i += 2;
      if (depth === 0) return i;
    } else {
      i += 1;
    }
  }
  return i;
};

const stringLiteralEnd = (swift: string, start: number): number => {
  let i = start + 1;
  while (i < swift.length) {
    const char = swift.charAt(i);
    if (char === '\\') i += 2;
    else if (char === '"' || char === '\n') return i + 1;
    else i += 1;
  }
  return i;
};

const withoutComments = (swift: string): string => {
  let code = '';
  let i = 0;
  while (i < swift.length) {
    const pair = swift.slice(i, i + 2);
    if (pair === '//') {
      const lineEnd = swift.indexOf('\n', i);
      i = lineEnd === -1 ? swift.length : lineEnd;
    } else if (pair === '/*') {
      i = blockCommentEnd(swift, i);
      code += ' ';
    } else if (swift.charAt(i) === '"') {
      const end = stringLiteralEnd(swift, i);
      code += swift.slice(i, end);
      i = end;
    } else {
      code += swift.charAt(i);
      i += 1;
    }
  }
  return code;
};

const PACKAGE_DECLARATION = /\.package\s*\(/g;
const PACKAGE_URL = /\.package\s*\(\s*(?:name\s*:\s*"[^"]*"\s*,\s*)?url\s*:\s*"([^"]+)"\s*[,)]/g;
const PACKAGE_PATH = /\.package\s*\(\s*(?:name\s*:\s*"[^"]*"\s*,\s*)?path\s*:/g;

export const declaresDependencies = (packageSwift: string): boolean =>
  /\.package\s*\(/.test(withoutComments(packageSwift));

const normalizedUrl = (url: string): string => url.replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase();

interface DeclaredPackage {
  readonly identity: string;
  readonly url: string;
}

const packagesIn = (code: string): readonly DeclaredPackage[] =>
  [...code.matchAll(PACKAGE_URL)].map((match) => {
    const url = match[1] ?? '';
    return { identity: normalizedUrl(url).split('/').at(-1) ?? url, url };
  });

export const declaredPackages = (packageSwift: string): readonly DeclaredPackage[] =>
  packagesIn(withoutComments(packageSwift));

const countOf = (pattern: RegExp, text: string): number => [...text.matchAll(pattern)].length;

export const declarationProblems = (
  packageDir: string,
  packageSwift: string,
  pins: readonly SwiftPin[],
): string[] => {
  const code = withoutComments(packageSwift);
  const pinsByIdentity = new Map(pins.map((pin) => [pin.identity, pin]));
  const declared = packagesIn(code);
  const problems = declared.flatMap(({ identity, url }) => {
    const pin = pinsByIdentity.get(identity);
    if (pin === undefined) return [`${packageDir}: declares ${identity}, which Package.resolved does not pin.`];
    if (normalizedUrl(pin.location) !== normalizedUrl(url)) {
      return [`${packageDir}: declares ${identity} from ${url}, but Package.resolved pins it from ${pin.location}.`];
    }
    return [];
  });
  const paths = countOf(PACKAGE_PATH, code);
  if (paths > 0) {
    problems.push(`${packageDir}: declares a path dependency; only remote source-control dependencies are allowed.`);
  }
  const unverifiable = countOf(PACKAGE_DECLARATION, code) - declared.length - paths;
  if (unverifiable > 0) {
    problems.push(
      `${packageDir}: ${String(unverifiable)} dependency declaration(s) not in the literal .package(url: "…") form; the licence check cannot verify them.`,
    );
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
    const locations: readonly string[] = typeof policy.location === 'string' ? [policy.location] : policy.location;
    if (!locations.includes(pin.location)) {
      problems.push(`${where} resolves from ${pin.location}, but its licence entry is for ${locations.join(' or ')}.`);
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
    problems.push(...declarationProblems(packageDir, packageSwift, parsed.data.pins));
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
if (
  entryPath !== undefined &&
  existsSync(entryPath) &&
  realpathSync(entryPath) === realpathSync(fileURLToPath(import.meta.url))
) {
  runCli();
}
