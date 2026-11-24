import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const repoRoot = join(import.meta.dirname, '..');
const backupScript = join(repoRoot, 'ops/backup/backup.sh');
const restoreScript = join(repoRoot, 'ops/backup/restore.sh');
const PASSPHRASE = 'correct-horse-battery-staple-0f3a9c';
const realGpg = spawnSync('sh', ['-c', 'command -v gpg'], { encoding: 'utf8' }).stdout.trim();

const stub = (dir: string, name: string, body: string): void => {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\nprintf '%s %s\\n' "${name}" "$*" >>"$STUB_LOG"\nenv >>"$STUB_ENV_LOG"\n${body}\n`);
  chmodSync(path, 0o755);
};

const versionLine = (tool: string): string => `if [ "$1" = --version ]; then echo "${tool} (PostgreSQL) \${STUB_MAJOR:-16}.9"; exit 0; fi`;

interface Sandbox {
  root: string;
  bin: string;
  backups: string;
  passphraseFile: string;
  log: string;
  envLog: string;
}

let box: Sandbox;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'backup-scripts-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const backups = join(root, 'backups');
  const passphraseFile = join(root, 'passphrase');
  writeFileSync(passphraseFile, `${PASSPHRASE}\n`, { mode: 0o600 });
  stub(bin, 'gpg', `exec "${realGpg}" "$@"`);
  stub(bin, 'pg_dump', `${versionLine('pg_dump')}\nif [ -n "\${STUB_DUMP_FAIL:-}" ]; then exit 3; fi\nprintf 'PGDMP-stub-payload'`);
  stub(bin, 'pg_restore', [
    versionLine('pg_restore'),
    'last=""; for arg in "$@"; do last="$arg"; done',
    'if [ "$1" = --list ]; then',
    '  if [ -n "${STUB_LIST_FAIL:-}" ]; then exit 1; fi',
    '  [ "$(head -c 5 "$last")" = PGDMP ] || exit 1',
    '  echo "; Archive created by stub"; exit 0',
    'fi',
    'printf "restored-payload %s\\n" "$(cat "$last")" >>"$STUB_LOG"',
  ].join('\n'));
  for (const tool of ['dropdb', 'createdb', 'vacuumdb']) stub(bin, tool, 'exit 0');
  box = { root, bin, backups, passphraseFile, log: join(root, 'calls.log'), envLog: join(root, 'env.log') };
  writeFileSync(box.log, '');
  writeFileSync(box.envLog, '');
});

afterEach(() => {
  rmSync(box.root, { recursive: true, force: true });
});

const baseEnv = (): NodeJS.ProcessEnv => ({
  PATH: `${box.bin}:${process.env['PATH'] ?? ''}`,
  HOME: box.root,
  TMPDIR: box.root,
  STUB_LOG: box.log,
  STUB_ENV_LOG: box.envLog,
});

const runBackup = (env: NodeJS.ProcessEnv = {}) =>
  spawnSync('sh', [backupScript, 'once'], {
    encoding: 'utf8',
    env: { ...baseEnv(), BACKUP_DIR: box.backups, BACKUP_PASSPHRASE_FILE: box.passphraseFile, ...env },
  });

const runRestore = (dump: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync('sh', [restoreScript, dump], {
    encoding: 'utf8',
    env: { ...baseEnv(), PASSPHRASE_FILE: box.passphraseFile, RESTORE_MODE: 'direct', RESTORE_DATABASE: 'taskoid_restore', RESTORE_CONFIRM: 'taskoid_restore', ...env },
  });

const published = (): string[] => (existsSync(box.backups) ? readdirSync(box.backups).sort() : []);

describe('backup.sh', () => {
  it('publishes an encrypted, verified artifact with a matching SHA-256 sidecar', () => {
    const result = runBackup();
    expect(result.status, result.stderr).toBe(0);
    const artifact = result.stdout.trim();
    expect(artifact).toMatch(/\/taskoid-\d{8}T\d{6}Z\.dump\.gpg$/);
    expect(statSync(artifact).mode & 0o777).toBe(0o600);
    expect(readFileSync(artifact).subarray(0, 5).toString()).not.toBe('PGDMP');
    const [digest, name] = readFileSync(`${artifact}.sha256`, 'utf8').trim().split(/\s+/);
    expect(name).toBe(artifact.split('/').at(-1));
    expect(spawnSync('sha256sum', [artifact], { encoding: 'utf8' }).stdout.split(' ')[0]).toBe(digest);
    expect(readFileSync(box.log, 'utf8')).toMatch(/^pg_restore --list \S+\/verify\.dump$/m);
    expect(published().filter((file) => !file.startsWith('.'))).toHaveLength(2);
    expect(published().some((file) => file.endsWith('.partial'))).toBe(false);
  });

  it('never passes the passphrase on a command line, in a child environment or in its output', () => {
    const result = runBackup();
    expect(result.status, result.stderr).toBe(0);
    const gpgCalls = readFileSync(box.log, 'utf8').split('\n').filter((line) => line.startsWith('gpg '));
    expect(gpgCalls).toHaveLength(2);
    for (const call of gpgCalls) expect(call).toContain(`--passphrase-file ${box.passphraseFile}`);
    expect(readFileSync(box.log, 'utf8')).not.toContain(PASSPHRASE);
    expect(readFileSync(box.envLog, 'utf8')).not.toContain(PASSPHRASE);
    expect(`${result.stdout}${result.stderr}`).not.toContain(PASSPHRASE);
  });

  it('refuses to publish an artifact whose catalog verification failed', () => {
    const result = runBackup({ STUB_LIST_FAIL: '1' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('verification failed');
    expect(published().filter((file) => file !== '.last-success')).toEqual([]);
    expect(published()).not.toContain('.last-success');
  });

  it('refuses to publish when pg_dump fails mid-stream', () => {
    const result = runBackup({ STUB_DUMP_FAIL: '1' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('pg_dump failed');
    expect(published()).toEqual([]);
  });

  it('refuses a missing or empty passphrase file and a wrong pg_dump major', () => {
    writeFileSync(box.passphraseFile, '');
    expect(runBackup().stderr).toContain('passphrase file is missing, unreadable or empty');
    writeFileSync(box.passphraseFile, PASSPHRASE);
    const wrongMajor = runBackup({ STUB_MAJOR: '17' });
    expect(wrongMajor.status).not.toBe(0);
    expect(wrongMajor.stderr).toContain('pg_dump major 16 is required');
    expect(published()).toEqual([]);
  });

  it('rotates artifacts older than the retention window and keeps the new one', () => {
    mkdirSync(box.backups);
    const stale = join(box.backups, 'taskoid-20000101T000000Z.dump.gpg');
    const unrelated = join(box.backups, 'notes.txt');
    for (const file of [stale, `${stale}.sha256`, unrelated]) {
      writeFileSync(file, 'old');
      utimesSync(file, new Date('2000-01-01'), new Date('2000-01-01'));
    }
    const result = runBackup({ BACKUP_RETENTION_DAYS: '2' });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(stale) || existsSync(`${stale}.sha256`)).toBe(false);
    expect(existsSync(unrelated)).toBe(true);
    expect(existsSync(result.stdout.trim())).toBe(true);
  });

  it('rejects invalid configuration before touching the database', () => {
    expect(runBackup({ BACKUP_RETENTION_DAYS: '0' }).status).not.toBe(0);
    expect(runBackup({ BACKUP_PREFIX: '../escape' }).status).not.toBe(0);
    expect(spawnSync('sh', [backupScript, 'sometimes'], { encoding: 'utf8', env: baseEnv() }).status).toBe(2);
    expect(readFileSync(box.log, 'utf8')).toBe('');
  });
});

describe('restore.sh', () => {
  const backupArtifact = (): string => {
    const result = runBackup();
    expect(result.status, result.stderr).toBe(0);
    writeFileSync(box.log, '');
    return result.stdout.trim();
  };

  it('verifies, decrypts and restores into the confirmed target database', () => {
    const artifact = backupArtifact();
    const result = runRestore(artifact);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('checksum verified');
    const calls = readFileSync(box.log, 'utf8');
    const order = ['dropdb --maintenance-db postgres --force --if-exists taskoid_restore', 'createdb --maintenance-db postgres taskoid_restore', 'pg_restore --dbname taskoid_restore --exit-on-error --no-owner --no-privileges', 'restored-payload PGDMP-stub-payload'];
    let cursor = 0;
    for (const step of order) {
      const at = calls.indexOf(step, cursor);
      expect(at, `${step} in\n${calls}`).toBeGreaterThanOrEqual(cursor);
      cursor = at;
    }
    expect(`${calls}${readFileSync(box.envLog, 'utf8')}${result.stdout}${result.stderr}`).not.toContain(PASSPHRASE);
  });

  it('refuses without RESTORE_CONFIRM equal to the target database', () => {
    const artifact = backupArtifact();
    for (const confirm of ['', 'restore-taskoid', 'taskoid']) {
      const result = runRestore(artifact, { RESTORE_CONFIRM: confirm });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('RESTORE_CONFIRM');
    }
    expect(runRestore(artifact, { RESTORE_DATABASE: 'postgres', RESTORE_CONFIRM: 'postgres' }).stderr).toContain('unsafe target database');
    expect(readFileSync(box.log, 'utf8')).not.toContain('dropdb');
  });

  it('verifies the checksum before decrypting', () => {
    const artifact = backupArtifact();
    writeFileSync(`${artifact}.sha256`, `${'0'.repeat(64)}  ${artifact.split('/').at(-1) ?? ''}\n`);
    const mismatch = runRestore(artifact);
    expect(mismatch.status).toBe(2);
    expect(mismatch.stderr).toContain('checksum mismatch');
    rmSync(`${artifact}.sha256`);
    expect(runRestore(artifact).stderr).toContain('checksum sidecar is required');
    expect(readFileSync(box.log, 'utf8')).toBe('');
  });

  it('refuses a plain, unencrypted dump even with a valid sidecar', () => {
    const plain = join(box.root, 'taskoid-plain.dump.gpg');
    writeFileSync(plain, 'PGDMP-stub-payload');
    const digest = spawnSync('sha256sum', [plain], { encoding: 'utf8' }).stdout.split(' ')[0] ?? '';
    writeFileSync(`${plain}.sha256`, `${digest}  taskoid-plain.dump.gpg\n`);
    const result = runRestore(plain);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('refusing a plain, unencrypted pg_dump file');
    expect(readFileSync(box.log, 'utf8')).toBe('');
  });

  it('refuses a file that is not an integrity-protected encrypted artifact', () => {
    const forged = join(box.root, 'taskoid-forged.dump.gpg');
    writeFileSync(forged, 'not an OpenPGP message at all');
    const digest = spawnSync('sha256sum', [forged], { encoding: 'utf8' }).stdout.split(' ')[0] ?? '';
    writeFileSync(`${forged}.sha256`, `${digest}  taskoid-forged.dump.gpg\n`);
    const result = runRestore(forged);
    expect(result.status).not.toBe(0);
    expect(readFileSync(box.log, 'utf8')).not.toContain('dropdb');
  });
});

describe('backup scripts never put a passphrase on a command line', () => {
  const sources = ['ops/backup/backup.sh', 'ops/backup/restore.sh', 'ops/backup/cronjob.yaml', 'docker-compose.prod.yml'];

  it.each(sources)('%s reads the passphrase only through --passphrase-file', (rel) => {
    const source = readFileSync(join(repoRoot, rel), 'utf8');
    expect(source).not.toMatch(/--passphrase(?!-file)/);
    expect(source).not.toMatch(/PASSPHRASE\s*[:=]\s*["']?\$\(/);
    expect(source).not.toMatch(/set\s+-[a-z]*x/);
    if (/\bgpg\b/.test(source)) expect(source).toContain('--passphrase-file');
  });
});
