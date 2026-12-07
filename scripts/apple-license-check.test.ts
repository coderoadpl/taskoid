import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  checkAppleLicenses,
  declarationProblems,
  declaredPackages,
  declaresDependencies,
  parsePackageResolved,
  pinProblems,
  type SwiftPin,
  type SwiftPinPolicy,
} from './apple-license-check.js';

const repoRoot = join(import.meta.dirname, '..');

const yamsPolicy: Record<string, SwiftPinPolicy> = {
  yams: { location: 'https://github.com/jpsim/Yams.git', license: 'MIT' },
};

const yamsPin = (overrides: Partial<SwiftPin> = {}): SwiftPin => ({
  identity: 'yams',
  kind: 'remoteSourceControl',
  location: 'https://github.com/jpsim/Yams.git',
  state: { revision: 'abc', version: '5.4.0' },
  ...overrides,
});

const resolvedFile = (pins: readonly SwiftPin[]): string => JSON.stringify({ originHash: 'x', pins, version: 3 });

const scratchDirs: string[] = [];

const scratchRepo = (packages: Record<string, { manifest?: string; resolved?: string }>): string => {
  const root = mkdtempSync(join(tmpdir(), 'apple-license-'));
  scratchDirs.push(root);
  mkdirSync(join(root, 'apple'), { recursive: true });
  copyFileSync(join(repoRoot, 'apple', 'LICENSE'), join(root, 'apple', 'LICENSE'));
  for (const [dir, files] of Object.entries(packages)) {
    mkdirSync(join(root, dir), { recursive: true });
    if (files.manifest !== undefined) writeFileSync(join(root, dir, 'Package.swift'), files.manifest);
    if (files.resolved !== undefined) writeFileSync(join(root, dir, 'Package.resolved'), files.resolved);
  }
  return root;
};

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('apple-license-check', () => {
  it('passes on the committed apple/ tree', () => {
    const report = checkAppleLicenses(repoRoot);
    expect(report.problems).toEqual([]);
    expect(report.pins).toBeGreaterThan(0);
  });

  it('parses version 2 and 3 pin files and rejects other shapes', () => {
    expect(parsePackageResolved(resolvedFile([yamsPin()]))).toHaveLength(1);
    expect(parsePackageResolved(JSON.stringify({ pins: [], version: 2 }))).toEqual([]);
    expect(() => parsePackageResolved(JSON.stringify({ object: { pins: [] }, version: 1 }))).toThrow();
  });

  it('detects declared dependencies in a manifest', () => {
    expect(declaresDependencies('dependencies: [ .package(url: "x", exact: "1.0.0") ]')).toBe(true);
    expect(declaresDependencies('targets: [ .target(name: "A") ]')).toBe(false);
    expect(declaresDependencies('.package /* local */ (path: "../Local")')).toBe(true);
    expect(declaresDependencies('// .package(url: "https://example.org/x.git", from: "1.0.0")')).toBe(false);
  });

  it('derives SwiftPM identities from every declared package URL', () => {
    const manifest = [
      '.package(url: "https://github.com/jpsim/Yams.git", exact: "5.4.0"),',
      '.package(name: "GRDB", url: "https://github.com/groue/GRDB.swift", from: "7.0.0"),',
      '.package(\n  url: "https://example.com/Org/Thing/",\n  branch: "main"),',
    ].join('\n');
    expect(declaredPackages(manifest).map((declared) => declared.identity)).toEqual(['yams', 'grdb.swift', 'thing']);
    expect(declaredPackages('targets: []')).toEqual([]);
  });

  const yamsManifest = '.package(url: "https://github.com/jpsim/Yams.git", exact: "5.4.0")';

  it('accepts a declared URL that matches its pin with or without .git and a trailing slash', () => {
    expect(declarationProblems('apple/Tools', yamsManifest, [yamsPin()])).toEqual([]);
    expect(
      declarationProblems('apple/Tools', '.package(url: "https://github.com/JPSim/Yams/", exact: "5.4.0")', [yamsPin()]),
    ).toEqual([]);
  });

  it('rejects a declared URL from another origin than the pin of the same identity', () => {
    expect(
      declarationProblems('apple/Tools', '.package(url: "https://example.org/other/Yams.git", exact: "5.4.0")', [
        yamsPin(),
      ]),
    ).toEqual([
      'apple/Tools: declares yams from https://example.org/other/Yams.git, but Package.resolved pins it from https://github.com/jpsim/Yams.git.',
    ]);
  });

  it('rejects declarations the check cannot verify', () => {
    const unverifiable =
      'apple/Tools: 1 dependency declaration(s) not in the literal .package(url: "…") form; the licence check cannot verify them.';
    for (const declaration of [
      '.package(id: "jpsim.yams", exact: "5.4.0")',
      '.package(url: yamsURL, exact: "5.4.0")',
      '.package(url: "https://github.com/jpsim/Yams.git".lowercased(), exact: "5.4.0")',
    ]) {
      expect(declarationProblems('apple/Tools', `${yamsManifest},\n${declaration}`, [yamsPin()])).toEqual([unverifiable]);
    }
  });

  it('ignores declarations inside comments', () => {
    const manifest = [
      `${yamsManifest},`,
      '// .package(id: "org.example", exact: "1.0.0"),',
      '/* .package(url: "https://example.org/x.git", from: "1.0.0") /* nested */ .package(path: "../Local") */',
    ].join('\n');
    expect(declarationProblems('apple/Tools', manifest, [yamsPin()])).toEqual([]);
  });

  it('rejects a declared dependency that Package.resolved does not pin', () => {
    const root = scratchRepo({
      'apple/Tools': {
        manifest: [
          '.package(url: "https://github.com/jpsim/Yams.git", exact: "5.4.0"),',
          '.package(url: "https://github.com/groue/GRDB.git", exact: "7.0.0"),',
        ].join('\n'),
        resolved: resolvedFile([yamsPin()]),
      },
    });
    expect(checkAppleLicenses(root, ['apple/Tools'], yamsPolicy).problems).toEqual([
      'apple/Tools: declares grdb, which Package.resolved does not pin.',
    ]);
  });

  it('rejects a path dependency in the manifest', () => {
    expect(declarationProblems('apple/Tools', '.package(path: "../Local")', [])).toEqual([
      'apple/Tools: declares a path dependency; only remote source-control dependencies are allowed.',
    ]);
    expect(declarationProblems('apple/Tools', '.package(name: "Local", path: "../Local")', [])).toHaveLength(1);
    expect(declarationProblems('apple/Tools', '.package(/* local */ path: "../Local")', [])).toHaveLength(1);
    expect(declarationProblems('apple/Tools', '.package /* local */ (path: "../Local")', [])).toHaveLength(1);
  });

  it('accepts a tagged pin from the allow-listed location', () => {
    expect(pinProblems('apple/Tools', [yamsPin()], yamsPolicy)).toEqual([]);
  });

  it('rejects an identity without a licence entry', () => {
    expect(pinProblems('apple/Tools', [yamsPin({ identity: 'grdb' })], yamsPolicy)).toEqual([
      'apple/Tools: grdb has no licence entry in SWIFT_PIN_LICENSES (scripts/apple-license-check.ts).',
    ]);
  });

  it('rejects a pin resolved from another location, a branch pin and a non-remote kind', () => {
    const problems = pinProblems(
      'apple/Tools',
      [yamsPin({ kind: 'localSourceControl', location: 'https://example.com/Yams.git', state: { revision: 'abc' } })],
      yamsPolicy,
    );
    expect(problems).toHaveLength(3);
    expect(problems.join('\n')).toMatch(/localSourceControl/);
    expect(problems.join('\n')).toMatch(/example\.com/);
    expect(problems.join('\n')).toMatch(/not a tagged version/);
  });

  it('accepts any of several exact locations and nothing else', () => {
    const policy = { yams: { location: ['https://github.com/jpsim/Yams.git', 'https://github.com/jpsim/Yams'], license: 'MIT' } };
    expect(pinProblems('apple/Kit', [yamsPin({ location: 'https://github.com/jpsim/Yams' })], policy)).toEqual([]);
    expect(pinProblems('apple/Kit', [yamsPin()], policy)).toEqual([]);
    expect(pinProblems('apple/Kit', [yamsPin({ location: 'https://github.com/jpsim/yams' })], policy)).toEqual([
      'apple/Kit: yams resolves from https://github.com/jpsim/yams, but its licence entry is for https://github.com/jpsim/Yams.git or https://github.com/jpsim/Yams.',
    ]);
  });

  it('rejects a licence outside the allow-list', () => {
    const gpl = { yams: { location: 'https://github.com/jpsim/Yams.git', license: 'GPL-3.0-only' } };
    expect(pinProblems('apple/Tools', [yamsPin()], gpl)).toEqual([
      'apple/Tools: yams is GPL-3.0-only, which is not on the allow-list.',
    ]);
  });

  it('requires a committed Package.resolved only when the manifest declares dependencies', () => {
    const root = scratchRepo({
      'apple/Kit': { manifest: 'targets: []' },
      'apple/Tools': { manifest: '.package(url: "https://github.com/jpsim/Yams.git", exact: "5.4.0")' },
    });
    expect(checkAppleLicenses(root, ['apple/Kit', 'apple/Tools'], yamsPolicy).problems).toEqual([
      'apple/Tools: declares dependencies but Package.resolved is not committed.',
      'SWIFT_PIN_LICENSES lists yams, which no Package.resolved pins.',
    ]);
  });

  it('reports a missing manifest, a malformed pin file and a missing Apache LICENSE', () => {
    const root = scratchRepo({
      'apple/Missing': {},
      'apple/Tools': { manifest: '.package(', resolved: JSON.stringify({ pins: [], version: 1 }) },
    });
    rmSync(join(root, 'apple', 'LICENSE'));
    expect(checkAppleLicenses(root, ['apple/Missing', 'apple/Tools'], {}).problems).toEqual([
      'apple/LICENSE must hold the Apache License 2.0 text (PRD §13.1).',
      'apple/Missing: Package.swift is missing.',
      'apple/Tools: Package.resolved is not a version 2 or 3 pin file.',
    ]);
  });

  it('counts pins across packages and passes a clean scratch tree', () => {
    const root = scratchRepo({
      'apple/Kit': { manifest: yamsManifest, resolved: resolvedFile([yamsPin()]) },
      'apple/Tools': { manifest: yamsManifest, resolved: resolvedFile([yamsPin()]) },
    });
    expect(checkAppleLicenses(root, ['apple/Kit', 'apple/Tools'], yamsPolicy)).toEqual({
      problems: [],
      packages: 2,
      pins: 2,
    });
  });
});
