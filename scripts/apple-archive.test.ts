import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const archiveScript = join(import.meta.dirname, '..', 'apple', 'scripts', 'archive.sh');

let root: string;
let script: string;
let log: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'apple-archive-'));
  const bin = join(root, 'bin');
  const scripts = join(root, 'apple', 'scripts');
  mkdirSync(bin);
  mkdirSync(scripts, { recursive: true });
  script = join(scripts, 'archive.sh');
  log = join(root, 'calls.log');
  copyFileSync(archiveScript, script);
  const stub = '#!/bin/sh\nprintf "%s\\n" "$0" >>"$STUB_LOG"\nexit 99\n';
  for (const command of ['xcodebuild', 'swift', 'xcodegen', 'ditto', 'mkdir', 'mv', 'rmdir']) {
    writeFileSync(join(bin, command), stub, { mode: 0o755 });
  }
  writeFileSync(join(scripts, 'bootstrap.sh'), stub, { mode: 0o755 });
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
      expect.stringMatching(/^mkdir .*\/Applications\/\.taskoid-install-\d+$/),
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

  it.each(['mac-local', 'ios-archive', 'ios-upload'])('refuses %s without the local team file', (subcommand) => {
    const result = run([subcommand], { TASKOID_UPLOAD_OK: '1' });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('O1: set DEVELOPMENT_TEAM in apple/Config/Local.xcconfig.\n');
    expectNoEffects();
  });
});
