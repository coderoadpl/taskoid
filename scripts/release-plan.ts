export type Bump = 'major' | 'minor' | 'patch';

const STRICT_SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export const releaseBumpArgument = (args: readonly string[]): string | undefined =>
  args[0] === '--' ? args[1] : args[0];

export const nextVersion = (current: string, bump: Bump): string => {
  const match = STRICT_SEMVER.exec(current);
  if (match === null) throw new Error(`Version is not strict SemVer: ${current}`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
};

export const withVersion = (manifestText: string, next: string): string => {
  const pattern = /^(\s*"version"\s*:\s*")([^"]*)(",?\s*)$/gm;
  const matches = [...manifestText.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new Error(`Expected exactly one manifest version line, found ${matches.length}`);
  }
  return manifestText.replace(pattern, `$1${next}$3`);
};

export const VERSIONED_MANIFESTS: readonly string[] = ['package.json', 'packages/cli/package.json'];

export const versionDrift = (
  releaseVersion: string,
  manifests: ReadonlyArray<{ readonly path: string; readonly version: string | undefined }>,
): string[] =>
  manifests.flatMap(({ path, version }) =>
    version === releaseVersion
      ? []
      : [
          `[version] ${path} declares ${version ?? 'no version'} but the release is ${releaseVersion} — ` +
            `set it to ${releaseVersion} (pnpm run release bumps every versioned manifest).`,
        ],
  );

export const withReleaseHeading = (
  changelogText: string,
  version: string,
  isoDate: string,
): string => {
  if (changelogText.includes(`## v${version}`)) {
    throw new Error(`Changelog already contains v${version}`);
  }
  const heading = /^## /m.exec(changelogText);
  if (heading === null || heading.index === undefined) {
    throw new Error('Changelog has no level-two heading');
  }
  return `${changelogText.slice(0, heading.index)}## v${version} — ${isoDate}\n\n${changelogText.slice(heading.index)}`;
};

export const nextSteps = (version: string): string =>
  `${[
    'run pnpm run openapi:generate before pnpm run check to refresh the release version',
    'review the diff',
    `update the docs release-version tokens to ${version} — pnpm run doc-lint names every page ` +
      'that still quotes the old one',
    `commit it on release/v${version}`,
    'merge that PR into main',
    'open the main → production promotion PR',
    'let tag-release cut the tag after the owner merges',
  ].join('; ')}\n`;
