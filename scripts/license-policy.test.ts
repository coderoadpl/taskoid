import { describe, expect, it } from 'vitest';

import {
  declaredLicense,
  describeViolation,
  isLicenseAllowed,
  licenseViolations,
  type ClosureReader,
  type PackageManifest,
} from './license-policy.js';

describe('isLicenseAllowed', () => {
  it.each(['MIT', 'Apache-2.0', 'ISC', 'BSD-3-Clause', '0BSD', ' MIT '])('allows %s', (license) => {
    expect(isLicenseAllowed(license)).toBe(true);
  });

  it.each([
    'GPL-3.0-only',
    'GPL-2.0+',
    'AGPL-3.0-or-later',
    'FSL-1.1-ALv2',
    'LGPL-2.1-only',
    'SSPL-1.0',
    'UNLICENSED',
    'SEE LICENSE IN LICENSE.md',
    '',
  ])('rejects %s', (license) => {
    expect(isLicenseAllowed(license)).toBe(false);
  });

  it('allows a disjunction when any branch is allowed', () => {
    expect(isLicenseAllowed('(MIT OR CC0-1.0)')).toBe(true);
    expect(isLicenseAllowed('GPL-3.0-only OR MIT')).toBe(true);
  });

  it('requires every operand of a conjunction', () => {
    expect(isLicenseAllowed('MIT AND ISC')).toBe(true);
    expect(isLicenseAllowed('MIT AND GPL-3.0-only')).toBe(false);
    expect(isLicenseAllowed('(MIT OR GPL-3.0-only) AND LGPL-3.0-only')).toBe(false);
  });

  it('allows an allowed license with an allow-listed exception', () => {
    expect(isLicenseAllowed('Apache-2.0 WITH LLVM-exception')).toBe(true);
    expect(isLicenseAllowed('(Apache-2.0 WITH LLVM-exception) OR GPL-3.0-only')).toBe(true);
  });

  it.each([
    'MIT WITH Commons-Clause',
    'Apache-2.0 WITH Commons-Clause-1.0',
    'MIT WITH anything-at-all',
    'Apache-2.0 WITH llvm-exception',
    'Apache-2.0 WITH LLVM-exception AND MIT WITH Commons-Clause',
    'GPL-2.0-only WITH Classpath-exception-2.0',
    'GPL-2.0-only WITH LLVM-exception',
  ])('fails closed on the exception expression %s', (license) => {
    expect(isLicenseAllowed(license)).toBe(false);
  });

  it('judges exceptions against the allow-list it is given', () => {
    expect(isLicenseAllowed('MIT WITH Custom-exception', new Set(['MIT']), new Set(['Custom-exception']))).toBe(true);
    expect(isLicenseAllowed('MIT WITH LLVM-exception', new Set(['MIT']), new Set())).toBe(false);
  });

  it.each(['(MIT', 'MIT)', 'MIT OR', 'AND MIT', 'MIT WITH', 'MIT WITH OR', '()'])(
    'rejects the malformed expression %s',
    (license) => {
      expect(isLicenseAllowed(license)).toBe(false);
    },
  );
});

describe('declaredLicense', () => {
  it('reads the SPDX string, the legacy object and the legacy array', () => {
    expect(declaredLicense({ name: 'a', license: 'MIT' })).toBe('MIT');
    expect(declaredLicense({ name: 'a', license: { type: 'ISC' } })).toBe('ISC');
    expect(declaredLicense({ name: 'a', licenses: [{ type: 'MIT' }, { type: 'GPL-2.0' }] })).toBe(
      '(MIT) AND (GPL-2.0)',
    );
    expect(declaredLicense({ name: 'a' })).toBeNull();
    expect(declaredLicense({ name: 'a', licenses: [] })).toBeNull();
  });
});

const treeReader = (
  manifests: Record<string, PackageManifest>,
  links: Record<string, Record<string, string>>,
): ClosureReader => ({
  manifestAt: (dir) => {
    const manifest = manifests[dir];
    if (manifest === undefined) throw new Error(`no manifest at ${dir}`);
    return manifest;
  },
  resolve: (fromDir, dependency) => links[fromDir]?.[dependency] ?? null,
});

describe('licenseViolations', () => {
  it('passes a closure whose every package is allowed', () => {
    const reader = treeReader(
      {
        '/pkg': { name: '@taskoid/x', license: 'Apache-2.0', dependencies: { a: '^1' } },
        '/a': { name: 'a', version: '1.0.0', license: 'MIT', dependencies: { b: '^1' } },
        '/b': { name: 'b', version: '1.0.0', license: '(MIT OR CC0-1.0)' },
      },
      { '/pkg': { a: '/a' }, '/a': { b: '/b' } },
    );
    expect(licenseViolations('/pkg', reader)).toEqual([]);
  });

  it('reports a transitive copyleft dependency with the chain that pulls it in', () => {
    const reader = treeReader(
      {
        '/pkg': { name: '@taskoid/x', license: 'Apache-2.0', dependencies: { a: '^1' } },
        '/a': { name: 'a', version: '1.0.0', license: 'MIT', dependencies: { gpl: '^2' } },
        '/gpl': { name: 'gpl', version: '2.0.0', license: 'GPL-3.0-only' },
      },
      { '/pkg': { a: '/a' }, '/a': { gpl: '/gpl' } },
    );
    const violations = licenseViolations('/pkg', reader);
    expect(violations).toEqual([
      { kind: 'license', chain: ['@taskoid/x', 'a@1.0.0', 'gpl@2.0.0'], license: 'GPL-3.0-only' },
    ]);
    expect(violations.map(describeViolation)).toEqual([
      '@taskoid/x > a@1.0.0 > gpl@2.0.0: license GPL-3.0-only is not on the allow-list',
    ]);
  });

  it('fails closed on a package that declares no license', () => {
    const reader = treeReader({ '/pkg': { name: 'bare' } }, {});
    expect(licenseViolations('/pkg', reader).map(describeViolation)).toEqual([
      'bare: license (none declared) is not on the allow-list',
    ]);
  });

  it('fails closed on a required dependency that is not installed', () => {
    const reader = treeReader(
      {
        '/pkg': {
          name: 'p',
          license: 'MIT',
          dependencies: { gone: '^1' },
          peerDependencies: { peer: '^1' },
        },
      },
      {},
    );
    expect(licenseViolations('/pkg', reader).map(describeViolation)).toEqual([
      'p: dependency gone is not installed, so its license cannot be checked',
      'p: dependency peer is not installed, so its license cannot be checked',
    ]);
  });

  it('checks optional dependencies and optional peers only when installed', () => {
    const reader = treeReader(
      {
        '/pkg': {
          name: 'p',
          license: 'MIT',
          optionalDependencies: { native: '^1', absent: '^1' },
          peerDependencies: { integration: '^1', other: '^1' },
          peerDependenciesMeta: { integration: { optional: true }, other: { optional: true } },
        },
        '/native': { name: 'native', version: '1.0.0', license: 'LGPL-3.0-or-later' },
        '/integration': { name: 'integration', version: '1.0.0', license: 'SSPL-1.0' },
      },
      { '/pkg': { native: '/native', integration: '/integration' } },
    );
    expect(licenseViolations('/pkg', reader).map(describeViolation)).toEqual([
      'p > native@1.0.0: license LGPL-3.0-or-later is not on the allow-list',
      'p > integration@1.0.0: license SSPL-1.0 is not on the allow-list',
    ]);
  });

  it('visits a shared dependency once', () => {
    const reader = treeReader(
      {
        '/pkg': { name: 'p', license: 'MIT', dependencies: { a: '^1', b: '^1' } },
        '/a': { name: 'a', license: 'MIT', dependencies: { shared: '^1' } },
        '/b': { name: 'b', license: 'MIT', dependencies: { shared: '^1' } },
        '/shared': { name: 'shared', license: 'AGPL-3.0-only' },
      },
      { '/pkg': { a: '/a', b: '/b' }, '/a': { shared: '/shared' }, '/b': { shared: '/shared' } },
    );
    expect(licenseViolations('/pkg', reader)).toHaveLength(1);
  });
});
