import { describe, expect, it } from 'vitest';

import {
  cacheKey,
  clientPackageSet,
  compareDebianVersions,
  debianArch,
  inReleaseUrl,
  newestPackage,
  packagesIndexUrl,
  parsePackages,
  pgdgTarget,
  PGDG_KEY_FINGERPRINT,
  pgToolMajor,
  poolUrl,
  sha256IndexEntry,
  validSignatureFingerprints,
} from './pg-client-plan.js';

const digest = (char: string): string => char.repeat(64);

const stanza = (name: string, version: string, char: string): string => [
  `Package: ${name}`,
  `Version: ${version}`,
  'Architecture: amd64',
  `Filename: pool/main/p/${name}/${name}_${version}_amd64.deb`,
  'Size: 1234',
  `SHA256: ${digest(char)}`,
].join('\n');

const index = [
  stanza('postgresql-client-16', '16.14-1.pgdg24.04+1', 'a'),
  stanza('postgresql-client-16', '16.16-1.pgdg24.04+1', 'b'),
  stanza('postgresql-client-16', '16.9-1.pgdg24.04+1', 'c'),
  stanza('libpq5', '18.7-1.pgdg24.04+2', 'd'),
  stanza('libpq5', '19.0-2.pgdg24.04+1', 'e'),
  stanza('postgresql-client-17', '17.5-1.pgdg24.04+1', 'f'),
  'Package: broken\nVersion: 1\nFilename: ../../etc/passwd.deb\nSize: 1\nSHA256: ' + digest('0'),
].join('\n\n');

describe('PGDG target', () => {
  it('maps node architectures and reads overrides', () => {
    expect(debianArch('x64')).toBe('amd64');
    expect(debianArch('arm64')).toBe('arm64');
    expect(debianArch('ia32')).toBeUndefined();
    const target = pgdgTarget({ TASKOID_PGDG_SUITE: 'bookworm-pgdg' }, 'x64');
    expect(inReleaseUrl(target)).toBe('https://apt.postgresql.org/pub/repos/apt/dists/bookworm-pgdg/InRelease');
    expect(packagesIndexUrl(target)).toBe('https://apt.postgresql.org/pub/repos/apt/dists/bookworm-pgdg/main/binary-amd64/Packages.gz');
    expect(poolUrl(target, 'pool/main/x.deb')).toBe('https://apt.postgresql.org/pub/repos/apt/pool/main/x.deb');
    expect(() => pgdgTarget({}, 'mips')).toThrow(/no PGDG build/);
  });
});

describe('signed index parsing', () => {
  it('accepts only VALIDSIG fingerprints from the gpg status stream', () => {
    const status = [
      '[GNUPG:] NEWSIG',
      `[GNUPG:] GOODSIG 7FCC7D46ACCC4CF8 PostgreSQL Debian Repository`,
      `[GNUPG:] VALIDSIG ${PGDG_KEY_FINGERPRINT} 2026-11-24 1795539185 0 4 0 1 10 01 ${PGDG_KEY_FINGERPRINT}`,
      `[GNUPG:] BADSIG ${'A'.repeat(40)} forged`,
    ].join('\n');
    expect(validSignatureFingerprints(status)).toEqual([PGDG_KEY_FINGERPRINT]);
    expect(validSignatureFingerprints('[GNUPG:] GOODSIG X y')).toEqual([]);
  });

  it('reads an index entry only from the SHA256 section', () => {
    const release = [
      'Origin: apt.postgresql.org',
      'MD5Sum:',
      ` ${'1'.repeat(32)} 99 main/binary-amd64/Packages.gz`,
      'SHA256:',
      ` ${digest('2')} 5988293 main/binary-amd64/Packages`,
      ` ${digest('3')} 1502378 main/binary-amd64/Packages.gz`,
    ].join('\n');
    expect(sha256IndexEntry(release, 'main/binary-amd64/Packages.gz')).toEqual({ sha256: digest('3'), size: 1502378 });
    expect(sha256IndexEntry(release, 'main/binary-arm64/Packages.gz')).toBeUndefined();
  });

  it('parses package stanzas and drops entries with unsafe pool paths', () => {
    const packages = parsePackages(index);
    expect(packages).toHaveLength(6);
    expect(packages.every((pkg) => pkg.filename.startsWith('pool/'))).toBe(true);
  });
});

describe('package selection', () => {
  it('compares Debian versions numerically', () => {
    expect(compareDebianVersions('16.16-1', '16.9-1')).toBeGreaterThan(0);
    expect(compareDebianVersions('1:16.1-1', '16.1-1')).toBe(0);
    expect(compareDebianVersions('16.1', '16.1-1')).toBeLessThan(0);
  });

  it('picks the newest client of the major and a libpq at least as new', () => {
    const packages = parsePackages(index);
    expect(newestPackage(packages, 'postgresql-client-16')?.version).toBe('16.16-1.pgdg24.04+1');
    const { client, libpq } = clientPackageSet(packages, 16);
    expect(client.sha256).toBe(digest('b'));
    expect(libpq.version).toBe('19.0-2.pgdg24.04+1');
    expect(cacheKey(client, libpq)).toBe('16.16-1.pgdg24.04+1+libpq19.0-2.pgdg24.04+1');
  });

  it('fails when the index lacks the client or holds only an older libpq', () => {
    const packages = parsePackages(index);
    expect(() => clientPackageSet(packages, 15)).toThrow(/no postgresql-client-15/);
    expect(() => clientPackageSet(packages.filter((pkg) => pkg.name !== 'libpq5'), 16)).toThrow(/no libpq5/);
    expect(() => clientPackageSet(parsePackages([stanza('postgresql-client-16', '16.16-1', 'a'), stanza('libpq5', '15.2-1', 'b')].join('\n\n')), 16)).toThrow(/older than/);
  });

  it('reads the major from a tool version line', () => {
    expect(pgToolMajor('pg_dump (PostgreSQL) 16.16 (Ubuntu 16.16-1.pgdg24.04+1)\n', 'pg_dump')).toBe(16);
    expect(pgToolMajor('pg_restore (PostgreSQL) 17.2', 'pg_dump')).toBeUndefined();
  });
});
