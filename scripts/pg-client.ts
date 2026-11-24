import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import {
  cacheKey,
  clientPackageSet,
  inReleaseUrl,
  packagesIndexPath,
  packagesIndexUrl,
  parsePackages,
  pgdgTarget,
  PGDG_KEY_FINGERPRINT,
  PGDG_KEY_URL,
  pgToolMajor,
  poolUrl,
  sha256IndexEntry,
  validSignatureFingerprints,
  type DebPackage,
} from './pg-client-plan.js';

export interface PgClient {
  readonly binDir: string;
  readonly libDir: string | null;
  readonly version: string;
  readonly source: string;
}

const MAJOR = 16;
const VERIFIED_MARKER = '.verified.json';

export const pgClientEnv = (client: PgClient, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({
  ...base,
  PATH: [client.binDir, base['PATH'] ?? ''].join(delimiter),
  ...(client.libDir === null ? {} : { LD_LIBRARY_PATH: [client.libDir, base['LD_LIBRARY_PATH'] ?? ''].filter(Boolean).join(delimiter) }),
});

const toolVersion = (binDir: string, libDir: string | null): string | undefined => {
  const pgDump = join(binDir, 'pg_dump');
  if (!existsSync(pgDump)) return undefined;
  const env = pgClientEnv({ binDir, libDir, version: '', source: '' });
  const pgDumpVersion = spawnSync(pgDump, ['--version'], { encoding: 'utf8', env });
  const pgRestoreVersion = spawnSync(join(binDir, 'pg_restore'), ['--version'], { encoding: 'utf8', env });
  if (pgDumpVersion.status !== 0 || pgRestoreVersion.status !== 0) return undefined;
  if (pgToolMajor(pgDumpVersion.stdout, 'pg_dump') !== MAJOR || pgToolMajor(pgRestoreVersion.stdout, 'pg_restore') !== MAJOR) return undefined;
  return pgDumpVersion.stdout.trim();
};

const fromOverride = (): PgClient | undefined => {
  const binDir = process.env['TASKOID_PG_CLIENT_BIN'];
  if (!binDir) return undefined;
  const version = toolVersion(binDir, null);
  if (version === undefined) throw new Error(`TASKOID_PG_CLIENT_BIN=${binDir} holds no PostgreSQL ${String(MAJOR)} pg_dump and pg_restore`);
  return { binDir, libDir: null, version, source: 'TASKOID_PG_CLIENT_BIN' };
};

const fromPath = (): PgClient | undefined => {
  for (const dir of (process.env['PATH'] ?? '').split(delimiter).filter(Boolean)) {
    const version = toolVersion(dir, null);
    if (version !== undefined) return { binDir: dir, libDir: null, version, source: 'PATH' };
  }
  return undefined;
};

const cacheRoot = (): string =>
  process.env['TASKOID_PG_CLIENT_CACHE'] ?? join(process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache'), 'taskoid-pg-client');

const binDirFor = (dir: string): string => join(dir, 'root', 'usr', 'lib', 'postgresql', String(MAJOR), 'bin');

const libDirFor = (dir: string): string | null => {
  const usrLib = join(dir, 'root', 'usr', 'lib');
  const multiarch = existsSync(usrLib) ? readdirSync(usrLib).find((entry) => entry.endsWith('-linux-gnu')) : undefined;
  return multiarch === undefined ? null : join(usrLib, multiarch);
};

const fromCache = (): PgClient | undefined => {
  const root = cacheRoot();
  if (!existsSync(root)) return undefined;
  for (const entry of readdirSync(root).sort().reverse()) {
    const dir = join(root, entry);
    if (!existsSync(join(dir, VERIFIED_MARKER))) continue;
    const binDir = binDirFor(dir);
    const libDir = libDirFor(dir);
    const version = toolVersion(binDir, libDir);
    if (version !== undefined) return { binDir, libDir, version, source: `verified cache ${dir}` };
  }
  return undefined;
};

const download = async (url: string): Promise<Buffer> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} answered ${String(response.status)}`);
  return Buffer.from(await response.arrayBuffer());
};

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

const verifiedRelease = (workDir: string, key: Buffer, inRelease: Buffer): string => {
  const gnupgHome = join(workDir, 'gnupg');
  mkdirSync(gnupgHome, { mode: 0o700 });
  const gpg = (args: string[], input?: Buffer) =>
    spawnSync('gpg', ['--batch', '--no-tty', '--homedir', gnupgHome, ...args], { input, encoding: 'buffer' });
  const imported = gpg(['--import'], key);
  if (imported.status !== 0) throw new Error(`gpg could not import the PGDG key:\n${imported.stderr.toString()}`);
  const statusFile = join(workDir, 'gpg.status');
  const releasePath = join(workDir, 'InRelease');
  const plainPath = join(workDir, 'Release');
  writeFileSync(releasePath, inRelease);
  const verified = gpg(['--status-file', statusFile, '--output', plainPath, '--decrypt', releasePath]);
  const fingerprints = existsSync(statusFile) ? validSignatureFingerprints(readFileSync(statusFile, 'utf8')) : [];
  if (verified.status !== 0 || !fingerprints.includes(PGDG_KEY_FINGERPRINT)) {
    throw new Error(`the PGDG InRelease signature does not verify against key ${PGDG_KEY_FINGERPRINT}:\n${verified.stderr.toString()}`);
  }
  return readFileSync(plainPath, 'utf8');
};

const verifiedDeb = async (url: string, expected: DebPackage, dir: string): Promise<string> => {
  const deb = await download(url);
  if (deb.length !== expected.size || sha256(deb) !== expected.sha256) {
    throw new Error(`${expected.filename} does not match the size and SHA-256 in the signed index`);
  }
  const path = join(dir, `${expected.name}.deb`);
  writeFileSync(path, deb);
  return path;
};

const fromPgdg = async (): Promise<PgClient> => {
  const target = pgdgTarget(process.env, process.arch);
  if (spawnSync('dpkg-deb', ['--version']).status !== 0) {
    throw new Error('dpkg-deb is required to unpack the PGDG client packages; set TASKOID_PG_CLIENT_BIN to an existing PostgreSQL 16 client bin directory instead');
  }
  const workDir = mkdtempSync(join(tmpdir(), 'taskoid-pg-client-'));
  try {
    console.log(`pg-client: fetching the PGDG signing key and ${inReleaseUrl(target)}`);
    const release = verifiedRelease(workDir, await download(PGDG_KEY_URL), await download(inReleaseUrl(target)));
    const indexEntry = sha256IndexEntry(release, packagesIndexPath(target));
    if (indexEntry === undefined) throw new Error(`the signed InRelease lists no ${packagesIndexPath(target)}`);
    const indexGz = await download(packagesIndexUrl(target));
    if (indexGz.length !== indexEntry.size || sha256(indexGz) !== indexEntry.sha256) {
      throw new Error(`${packagesIndexPath(target)} does not match the signed InRelease`);
    }
    const { client, libpq } = clientPackageSet(parsePackages(gunzipSync(indexGz).toString('utf8')), MAJOR);
    const root = cacheRoot();
    const finalDir = join(root, cacheKey(client, libpq));
    mkdirSync(root, { recursive: true });
    const stagingDir = mkdtempSync(join(root, '.staging-'));
    try {
      const debDir = mkdtempSync(join(workDir, 'debs-'));
      for (const pkg of [client, libpq]) {
        console.log(`pg-client: downloading ${pkg.filename}`);
        const path = await verifiedDeb(poolUrl(target, pkg.filename), pkg, debDir);
        const extracted = spawnSync('dpkg-deb', ['-x', path, join(stagingDir, 'root')], { encoding: 'utf8' });
        if (extracted.status !== 0) throw new Error(`dpkg-deb could not unpack ${pkg.filename}:\n${extracted.stderr}`);
      }
      writeFileSync(join(stagingDir, VERIFIED_MARKER), `${JSON.stringify({
        method: 'PGDG apt repository, InRelease signature verified with gpg against the pinned key fingerprint, Packages.gz and each .deb checked by SHA-256 from the signed index',
        keyFingerprint: PGDG_KEY_FINGERPRINT,
        suite: target.suite,
        arch: target.arch,
        packages: [client, libpq],
        verifiedAt: new Date().toISOString(),
      }, null, 2)}\n`);
      rmSync(finalDir, { recursive: true, force: true });
      renameSync(stagingDir, finalDir);
    } finally {
      rmSync(stagingDir, { recursive: true, force: true });
    }
    const binDir = binDirFor(finalDir);
    const libDir = libDirFor(finalDir);
    const version = toolVersion(binDir, libDir);
    if (version === undefined) throw new Error(`the unpacked PGDG client in ${finalDir} does not run`);
    return { binDir, libDir, version, source: `PGDG ${target.suite} ${client.version} (verified)` };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
};

export const ensurePgClient = async (): Promise<PgClient> =>
  fromOverride() ?? fromPath() ?? fromCache() ?? (await fromPgdg());
