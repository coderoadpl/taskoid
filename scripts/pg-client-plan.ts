export const PGDG_KEY_URL = 'https://www.postgresql.org/media/keys/ACCC4CF8.asc';
export const PGDG_KEY_FINGERPRINT = 'B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8';
export const PGDG_MIRROR = 'https://apt.postgresql.org/pub/repos/apt';

export interface PgdgTarget {
  readonly mirror: string;
  readonly suite: string;
  readonly arch: string;
  readonly major: number;
}

export interface IndexEntry {
  readonly sha256: string;
  readonly size: number;
}

export interface DebPackage {
  readonly name: string;
  readonly version: string;
  readonly filename: string;
  readonly sha256: string;
  readonly size: number;
}

const DEBIAN_ARCH_BY_NODE_ARCH: Readonly<Record<string, string>> = { x64: 'amd64', arm64: 'arm64' };

export const debianArch = (nodeArch: string): string | undefined => DEBIAN_ARCH_BY_NODE_ARCH[nodeArch];

export const pgdgTarget = (env: Readonly<Record<string, string | undefined>>, nodeArch: string): PgdgTarget => {
  const arch = debianArch(nodeArch);
  if (arch === undefined) throw new Error(`no PGDG build for CPU architecture ${nodeArch}`);
  return {
    mirror: env['TASKOID_PGDG_MIRROR'] ?? PGDG_MIRROR,
    suite: env['TASKOID_PGDG_SUITE'] ?? 'noble-pgdg',
    arch,
    major: 16,
  };
};

export const inReleaseUrl = (target: PgdgTarget): string => `${target.mirror}/dists/${target.suite}/InRelease`;

export const packagesIndexPath = (target: PgdgTarget): string => `main/binary-${target.arch}/Packages.gz`;

export const packagesIndexUrl = (target: PgdgTarget): string =>
  `${target.mirror}/dists/${target.suite}/${packagesIndexPath(target)}`;

export const poolUrl = (target: PgdgTarget, filename: string): string => `${target.mirror}/${filename}`;

export const validSignatureFingerprints = (gpgStatus: string): string[] =>
  gpgStatus
    .split('\n')
    .map((line) => /^\[GNUPG:\] VALIDSIG ([0-9A-F]{40}) /.exec(line)?.[1])
    .filter((fingerprint): fingerprint is string => fingerprint !== undefined);

export const sha256IndexEntry = (release: string, path: string): IndexEntry | undefined => {
  let inSha256 = false;
  for (const line of release.split('\n')) {
    if (/^\S/.test(line)) {
      inSha256 = line.trim() === 'SHA256:';
      continue;
    }
    if (!inSha256) continue;
    const match = /^\s+([0-9a-f]{64})\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (match?.[3] === path && match[1] !== undefined && match[2] !== undefined) {
      return { sha256: match[1], size: Number(match[2]) };
    }
  }
  return undefined;
};

const stanzaField = (stanza: string, field: string): string | undefined =>
  new RegExp(`^${field}: (.+)$`, 'm').exec(stanza)?.[1]?.trim();

export const parsePackages = (index: string): DebPackage[] =>
  index.split(/\n\s*\n/).flatMap((stanza) => {
    const name = stanzaField(stanza, 'Package');
    const version = stanzaField(stanza, 'Version');
    const filename = stanzaField(stanza, 'Filename');
    const sha256 = stanzaField(stanza, 'SHA256');
    const size = stanzaField(stanza, 'Size');
    if (!name || !version || !filename || !sha256 || !size) return [];
    if (!/^[0-9a-f]{64}$/.test(sha256) || !/^\d+$/.test(size) || !/^pool\/[\w./+~-]+\.deb$/.test(filename)) return [];
    return [{ name, version, filename, sha256, size: Number(size) }];
  });

const versionParts = (version: string): number[] =>
  (version.replace(/^\d+:/, '').match(/\d+/g) ?? []).map(Number);

export const compareDebianVersions = (left: string, right: string): number => {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? -1) - (b[index] ?? -1);
    if (difference !== 0) return difference;
  }
  return 0;
};

export const newestPackage = (packages: readonly DebPackage[], name: string): DebPackage | undefined =>
  packages
    .filter((candidate) => candidate.name === name)
    .reduce<DebPackage | undefined>((best, candidate) =>
      best === undefined || compareDebianVersions(candidate.version, best.version) > 0 ? candidate : best, undefined);

export const clientPackageSet = (packages: readonly DebPackage[], major: number): { client: DebPackage; libpq: DebPackage } => {
  const client = newestPackage(packages, `postgresql-client-${String(major)}`);
  const libpq = newestPackage(packages, 'libpq5');
  if (client === undefined) throw new Error(`the PGDG index has no postgresql-client-${String(major)}`);
  if (libpq === undefined) throw new Error('the PGDG index has no libpq5');
  if (compareDebianVersions(libpq.version, client.version) < 0) {
    throw new Error(`libpq5 ${libpq.version} is older than postgresql-client-${String(major)} ${client.version}`);
  }
  return { client, libpq };
};

export const pgToolMajor = (versionOutput: string, tool: string): number | undefined => {
  const match = new RegExp(`^${tool} \\(PostgreSQL\\) (\\d+)`).exec(versionOutput.trim());
  return match?.[1] === undefined ? undefined : Number(match[1]);
};

export const cacheKey = (client: DebPackage, libpq: DebPackage): string =>
  `${client.version}+libpq${libpq.version}`.replace(/[^\w.+-]/g, '_');
