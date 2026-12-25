import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const archiveScript = join(import.meta.dirname, '..', 'apple', 'scripts', 'archive.sh');
const team = 'ABCDE12345';

let root: string;
let script: string;
let log: string;

const stubCommand = (command: string, body: string) => {
  writeFileSync(join(root, 'bin', command), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
};

const writeTeamConfig = () => {
  const config = join(root, 'apple', 'Config');
  mkdirSync(config);
  writeFileSync(join(config, 'Local.xcconfig'), `DEVELOPMENT_TEAM = ${team}\n`);
};

const stubMacBuild = () => {
  writeFileSync(join(root, 'apple', 'scripts', 'bootstrap.sh'), '#!/bin/sh\nexit 0\n');
  for (const command of ['mkdir', 'rmdir']) {
    stubCommand(command, `exec /bin/${command} "$@"`);
  }
  stubCommand('ditto', 'exec /bin/cp -R "$@"');
  stubCommand('mv', `
case "$1" in
  */.taskoid-install-*/Taskoid.app) [ "\${STUB_FAIL_INSTALL:-0}" != 1 ] || exit 1 ;;
esac
exec /bin/mv "$@"
`);
  stubCommand('xcodebuild', `
while [ "$#" -gt 0 ]; do
  if [ "$1" = -exportPath ]; then
    /bin/mkdir "$2/Taskoid.app" || exit 1
    printf '%s' new > "$2/Taskoid.app/version"
    exit
  fi
  shift
done
`);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'apple-archive-'));
  const bin = join(root, 'bin');
  const scripts = join(root, 'apple', 'scripts');
  mkdirSync(bin);
  mkdirSync(scripts, { recursive: true });
  script = join(scripts, 'archive.sh');
  log = join(root, 'calls.log');
  copyFileSync(archiveScript, script);
  const stub = 'printf "%s\\n" "$0" >>"$STUB_LOG"\nexit 99';
  for (const command of ['xcodebuild', 'swift', 'xcodegen', 'ditto', 'mkdir', 'mv', 'rmdir', 'plutil']) {
    stubCommand(command, stub);
  }
  writeFileSync(join(scripts, 'bootstrap.sh'), `#!/bin/sh\n${stub}\n`, { mode: 0o755 });
  writeFileSync(log, '');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  spawnSync('bash', [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: `${join(root, 'bin')}:${process.env['PATH'] ?? ''}`, HOME: root, STUB_LOG: log, ...env },
  });

const expectNoEffects = () => {
  expect(readFileSync(log, 'utf8')).toBe('');
  expect(existsSync(join(root, 'apple', 'build'))).toBe(false);
};

describe('archive.sh', () => {
  it.each([undefined, '0', 'true'])('requires the exact upload opt-in (got %s)', (value) => {
    const result = run(['ios-upload'], value === undefined ? {} : { TASKOID_UPLOAD_OK: value });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('ios-upload is a store upload; set TASKOID_UPLOAD_OK=1 to proceed.\n');
    expectNoEffects();
  });

  it('prints all archive, export and install commands without running them', () => {
    const installedApp = join(root, 'Applications', 'Taskoid.app');
    mkdirSync(installedApp, { recursive: true });
    const result = run(['--dry-run', 'all']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.trim().split('\n')).toEqual([
      expect.stringMatching(/^mkdir -p .*\/apple\/build$/),
      expect.stringMatching(/\/apple\/scripts\/bootstrap\.sh$/),
      expect.stringMatching(/^xcodebuild .* -scheme TaskoidMac -configuration Release .* -allowProvisioningUpdates DEVELOPMENT_TEAM=YOUR_TEAM_ID .*TaskoidMac\.xcarchive archive$/),
      expect.stringMatching(/^mkdir .*\/apple\/build\/export-mac-\d+$/),
      expect.stringMatching(/^xcodebuild -exportArchive .*TaskoidMac\.xcarchive .*ExportOptions-MacDeveloper\.plist .* -allowProvisioningUpdates$/),
      expect.stringMatching(/^mkdir -p .*\/Applications$/),
      expect.stringMatching(/^mkdir .*\/\.taskoid-install-\d+$/),
      expect.stringMatching(/^ditto .*\/export-mac-\d+\/Taskoid\.app .*\/\.taskoid-install-\d+\/Taskoid\.app$/),
      expect.stringMatching(/^mv .*\/Applications\/Taskoid\.app .*\/\.taskoid-install-\d+\/Taskoid\.previous\.app$/),
      expect.stringMatching(/^mv .*\/\.taskoid-install-\d+\/Taskoid\.app .*\/Applications\/Taskoid\.app$/),
      expect.stringMatching(/^mkdir -p .*\/apple\/build$/),
      expect.stringMatching(/\/apple\/scripts\/bootstrap\.sh$/),
      expect.stringMatching(/^xcodebuild .* -scheme TaskoidIOS -configuration Release -destination generic\/platform=iOS .* -allowProvisioningUpdates DEVELOPMENT_TEAM=YOUR_TEAM_ID .*TaskoidIOS\.xcarchive archive$/),
      expect.stringMatching(/^xcodebuild -exportArchive .*TaskoidIOS\.xcarchive .*ExportOptions-TestFlight\.plist .* -allowProvisioningUpdates$/),
    ]);
    expectNoEffects();
    expect(existsSync(installedApp)).toBe(true);
  });

  it('passes the build number to every archive only when it is set', () => {
    const archives = (env: NodeJS.ProcessEnv) =>
      run(['--dry-run', 'all'], env).stdout.split('\n').filter((line) => line.endsWith('.xcarchive archive'));
    const numbered = archives({ TASKOID_BUILD_NUMBER: '42.1' });
    expect(numbered).toHaveLength(2);
    for (const line of numbered) expect(line).toContain(' CURRENT_PROJECT_VERSION=42.1 ');
    expect(archives({}).join()).not.toContain('CURRENT_PROJECT_VERSION');
  });

  it.each(['0', '1.2.3.4', '7 PRODUCT_NAME=x', 'beta'])('rejects the build number "%s"', (value) => {
    const result = run(['--dry-run', 'ios-archive'], { TASKOID_BUILD_NUMBER: value });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('TASKOID_BUILD_NUMBER must be a build number such as 42 or 42.1.\n');
    expectNoEffects();
  });

  it.each([false, true])('keeps only Taskoid.app in Applications (install failure: %s)', (fails) => {
    writeTeamConfig();
    stubMacBuild();
    const applications = join(root, 'Applications');
    const installedApp = join(applications, 'Taskoid.app');
    mkdirSync(installedApp, { recursive: true });
    writeFileSync(join(installedApp, 'version'), 'old');

    const result = run(['mac-local'], { STUB_FAIL_INSTALL: fails ? '1' : '0' });

    expect(result.status, result.stderr).toBe(fails ? 1 : 0);
    expect(readdirSync(applications)).toEqual(['Taskoid.app']);
    expect(readFileSync(join(installedApp, 'version'), 'utf8')).toBe(fails ? 'old' : 'new');
    const stagingDirs = readdirSync(root).filter((entry) => entry.startsWith('.taskoid-install-'));
    expect(stagingDirs).toHaveLength(1);
    for (const staging of stagingDirs) {
      const previousApp = join(root, staging, 'Taskoid.previous.app');
      if (fails) {
        expect(existsSync(previousApp)).toBe(false);
      } else {
        expect(readFileSync(join(previousApp, 'version'), 'utf8')).toBe('old');
        expect(result.stdout).toBe(`Previous app saved at ${previousApp}\n`);
      }
    }
  });

  it.each([team, 'OTHER12345', ''])('only exports an archive with a matching team (got "%s")', (archiveTeam) => {
    writeTeamConfig();
    const archiveDir = join(root, 'apple', 'build', 'TaskoidIOS.xcarchive');
    mkdirSync(archiveDir, { recursive: true });
    stubCommand('plutil', `
[ "$*" = "-extract ApplicationProperties.Team raw -expect string -o - $STUB_INFO_PLIST" ] || exit 99
printf '%s\\n' plutil >> "$STUB_LOG"
[ -n "$STUB_ARCHIVE_TEAM" ] || exit 1
printf '%s\\n' "$STUB_ARCHIVE_TEAM"
`);
    stubCommand('xcodebuild', 'printf "%s\\n" "xcodebuild $1" >> "$STUB_LOG"');
    const result = run(['ios-upload'], {
      TASKOID_UPLOAD_OK: '1',
      STUB_ARCHIVE_TEAM: archiveTeam,
      STUB_INFO_PLIST: join(archiveDir, 'Info.plist'),
    });

    if (archiveTeam === team) {
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(log, 'utf8')).toBe('plutil\nxcodebuild -exportArchive\n');
    } else {
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain('cannot confirm that the archive team matches DEVELOPMENT_TEAM');
      expect(readFileSync(log, 'utf8')).toBe('plutil\n');
    }
  });

  it.each(['mac-local', 'ios-archive', 'ios-upload'])('refuses %s without the local team file', (subcommand) => {
    const result = run([subcommand], { TASKOID_UPLOAD_OK: '1' });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('O1: set DEVELOPMENT_TEAM in apple/Config/Local.xcconfig.\n');
    expectNoEffects();
  });
});
