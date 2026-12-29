import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { drillRestoreEnv } from './dr-drill-guards.js';

const repoRoot = join(import.meta.dirname, '..');
const backupScript = join(repoRoot, 'ops/backup/backup.sh');
const restoreScript = join(repoRoot, 'ops/backup/restore.sh');
const offsiteScript = join(repoRoot, 'ops/backup/offsite.sh');
const PASSPHRASE = 'correct-horse-battery-staple-0f3a9c';
const GPG_TESTS = { timeout: 30_000 };
const which = (name: string): string => spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
const realGpg = which('gpg');

beforeAll(() => {
  const missing = ['gpg', 'gpgconf', 'sha256sum'].filter((tool) => which(tool) === '');
  if (missing.length > 0) throw new Error(`${missing.join(', ')} must be on PATH for pnpm run check (GnuPG and coreutils; see docs/development.md)`);
});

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
  // macOS's default TMPDIR can make the nested gpg-agent socket exceed sun_path.
  const root = mkdtempSync('/tmp/taskoid-bak-');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const backups = join(root, 'backups');
  const passphraseFile = join(root, 'passphrase');
  writeFileSync(passphraseFile, `${PASSPHRASE}\n`, { mode: 0o600 });
  stub(bin, 'gpg', `exec "${realGpg}" "$@"`);
  stub(bin, 'pg_dump', `${versionLine('pg_dump')}\nif [ -n "\${STUB_DUMP_FAIL:-}" ]; then exit 3; fi\nprintf 'PGDMP-stub-payload'`);
  stub(bin, 'pg_restore', [
    'if [ "$1" = --version ]; then echo "pg_restore (PostgreSQL) ${STUB_RESTORE_MAJOR:-${STUB_MAJOR:-16}}.9"; exit 0; fi',
    'last=""; for arg in "$@"; do last="$arg"; done',
    'if [ "$1" = --list ]; then',
    '  if [ -n "${STUB_LIST_FAIL:-}" ]; then exit 1; fi',
    '  [ "$(head -c 5 "$last")" = PGDMP ] || exit 1',
    '  echo "; Archive created by stub"; exit 0',
    'fi',
    'printf "restored-payload %s\\n" "$(cat "$last")" >>"$STUB_LOG"',
  ].join('\n'));
  stub(bin, 'psql', [
    'case "$*" in',
    '  *"SHOW server_version_num;"*)',
    '    if [ -n "${STUB_SERVER_VERSION_FAIL:-}" ]; then exit 2; fi',
    '    printf "%s\\n" "${STUB_SERVER_VERSION_NUM:-${STUB_MAJOR:-16}0009}"',
    '    exit 0 ;;',
    'esac',
    'exit 0',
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

const runBackup = (env: NodeJS.ProcessEnv = {}, script = backupScript) =>
  spawnSync('sh', [script, 'once'], {
    encoding: 'utf8',
    env: { ...baseEnv(), BACKUP_DIR: box.backups, BACKUP_PASSPHRASE_FILE: box.passphraseFile, ...env },
  });

const runRestore = (dump: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync('sh', [restoreScript, dump], {
    encoding: 'utf8',
    env: { ...baseEnv(), PASSPHRASE_FILE: box.passphraseFile, RESTORE_MODE: 'direct', RESTORE_DATABASE: 'taskoid_restore', RESTORE_CONFIRM: 'taskoid_restore', ...env },
  });

const runBackupInOwnGroup = async (extra: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; stderr: string }> => {
  const child = spawn('sh', [backupScript, 'once'], {
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...baseEnv(), BACKUP_DIR: box.backups, BACKUP_PASSPHRASE_FILE: box.passphraseFile, ...extra },
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  const [code] = await once(child, 'close');
  return { code: typeof code === 'number' ? code : null, stderr };
};

const published = (): string[] => (existsSync(box.backups) ? readdirSync(box.backups).sort() : []);

const SOURCE_COUNTS = 'public.members 2\npublic.tenants 1\npublic.user 1\n';

const withSourceCounts = (): NodeJS.ProcessEnv => {
  const sql = join(box.root, 'table-counts.sql');
  writeFileSync(sql, readFileSync(join(repoRoot, 'ops/backup/table-counts.sql')));
  stub(box.bin, 'psql', [
    'for arg in "$@"; do case "$arg" in',
    '  snapshot_file=*) snapshot="${arg#*=}" ;; counts_file=*) counts="${arg#*=}" ;; ready_file=*) ready="${arg#*=}" ;;',
    'esac; done',
    '[ -z "${STUB_PSQL_CLOSED:-}" ] || trap \'exec 0<&-; : >"$STUB_PSQL_CLOSED"; exit 0\' TERM',
    '[ -z "${STUB_PSQL_PID:-}" ] || printf "%s\\n" "$$" >"$STUB_PSQL_PID"',
    'while IFS= read -r line; do',
    '  case "$line" in',
    '    "SELECT pg_export_snapshot();") printf "00000001-00000001-1\\n" >"$snapshot" ;;',
    `    "\\i :counts_sql") [ -z "\${STUB_COUNTS_FAIL:-}" ] || exit 3; if [ -n "\${STUB_COUNT_GATE:-}" ]; then until [ -e "$STUB_COUNT_GATE" ]; do "${which('sleep')}" 0.001; done; fi; if [ -n "\${STUB_SOURCE_COUNTS_FILE:-}" ]; then cat "$STUB_SOURCE_COUNTS_FILE" >"$counts"; else printf "%s" "$STUB_SOURCE_COUNTS" >"$counts"; fi ;;`,
    '    "\\qecho ready") printf "ready\\n" >"$ready"; [ -z "${STUB_COUNTS_READY:-}" ] || : >"$STUB_COUNTS_READY" ;;',
    '    "COMMIT;") exit "${STUB_COMMIT_FAIL:-0}" ;;',
    '  esac',
    'done',
  ].join('\n'));
  return { BACKUP_TABLE_COUNTS_SQL: sql, STUB_SOURCE_COUNTS: SOURCE_COUNTS };
};

const stubFailingMv = (failAt: string): NodeJS.ProcessEnv => {
  stub(box.bin, 'mv', [
    'n=$(cat "$STUB_MV_COUNT" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" >"$STUB_MV_COUNT"',
    'case ",$STUB_MV_FAIL," in *",$n,"* | *,all,*) exit 1 ;; esac',
    `exec "${which('mv')}" "$@"`,
  ].join('\n'));
  const counter = join(box.root, 'mv.count');
  writeFileSync(counter, '0');
  return { STUB_MV_COUNT: counter, STUB_MV_FAIL: failAt };
};

const runLoopUntil = async (env: NodeJS.ProcessEnv, done: (stderr: string, calls: string) => boolean): Promise<string> => {
  const child = spawn('sh', [backupScript, 'loop'], {
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...baseEnv(), BACKUP_DIR: box.backups, BACKUP_PASSPHRASE_FILE: box.passphraseFile, ...env },
  });
  const exited = once(child, 'exit');
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  try {
    await vi.waitFor(() => {
      if (!done(stderr, readFileSync(box.log, 'utf8'))) throw new Error(`still waiting; stderr so far:\n${stderr}`);
    }, { timeout: 25_000, interval: 50 });
  } finally {
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGTERM');
    await exited;
  }
  return stderr;
};

describe('backup.sh', GPG_TESTS, () => {
  it('publishes an encrypted, verified artifact with a matching SHA-256 sidecar', () => {
    const result = runBackup();
    expect(result.status, result.stderr).toBe(0);
    const artifact = result.stdout.trim();
    expect(artifact).toMatch(/\/taskoid-\d{8}T\d{6}Z-[A-Za-z0-9]{6}\.dump\.gpg$/);
    expect(statSync(artifact).mode & 0o777).toBe(0o600);
    expect(readFileSync(artifact).subarray(0, 5).toString()).not.toBe('PGDMP');
    const [digest, name] = readFileSync(`${artifact}.sha256`, 'utf8').trim().split(/\s+/);
    expect(name).toBe(artifact.split('/').at(-1));
    expect(spawnSync('sha256sum', [artifact], { encoding: 'utf8' }).stdout.split(' ')[0]).toBe(digest);
    expect(readFileSync(box.log, 'utf8')).toMatch(/^pg_restore --list \S+\/verify\.dump$/m);
    expect(published().filter((file) => !file.startsWith('.'))).toHaveLength(2);
    expect(published().some((file) => file.endsWith('.partial'))).toBe(false);
  });

  it('publishes metadata-only counts using the same snapshot as pg_dump when requested', () => {
    const result = runBackup(withSourceCounts());
    expect(result.status, result.stderr).toBe(0);
    const artifact = result.stdout.trim();
    expect(readFileSync(`${artifact}.counts`, 'utf8')).toBe(SOURCE_COUNTS);
    expect(statSync(`${artifact}.counts`).mode & 0o777).toBe(0o600);
    const calls = readFileSync(box.log, 'utf8');
    expect(calls).toContain('pg_dump --format=custom --no-owner --no-privileges --snapshot 00000001-00000001-1');
    expect(`${result.stdout}${result.stderr}`).not.toContain('public.members');
    expect(published().filter((file) => !file.startsWith('.'))).toHaveLength(3);
  });

  it('bounds pg_dump lock acquisition when importing the counting snapshot', () => {
    stub(box.bin, 'pg_dump', [
      versionLine('pg_dump'),
      'case " $* " in *" --lock-wait-timeout=10s "*) ;; *) exit 3 ;; esac',
      'printf PGDMP-stub-payload',
    ].join('\n'));
    const result = runBackup(withSourceCounts());
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(box.log, 'utf8')).toContain('--snapshot 00000001-00000001-1 --lock-wait-timeout=10s');
  });

  it('fails and cleans up when the dump cannot acquire its locks', () => {
    stub(box.bin, 'pg_dump', [
      versionLine('pg_dump'),
      'case " $* " in *" --lock-wait-timeout=10s "*) exit 3 ;; esac',
      'printf PGDMP-stub-payload',
    ].join('\n'));
    const result = runBackup(withSourceCounts());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('pg_dump failed; nothing was published');
    expect(published()).toEqual([]);
    expect(readdirSync(box.root).filter((name) => name.startsWith('taskoid-backup.'))).toEqual([]);
  });

  it.each([
    ['the default 60 seconds', undefined, 1],
    ['a configured 70 seconds', '70', 0],
  ])('uses %s for the count snapshot readiness deadline', (_name, timeout, status) => {
    const countsEnv = withSourceCounts();
    const ticks = join(box.root, 'ticks');
    const gate = join(box.root, 'counts-ready');
    writeFileSync(ticks, '0');
    stub(box.bin, 'sleep', [
      'n=$(cat "$STUB_WAIT_TICKS"); n=$((n + 1)); printf "%s" "$n" >"$STUB_WAIT_TICKS"',
      `if [ "$n" -ge 66 ]; then : >"$STUB_COUNT_GATE"; waits=0; until [ -e "$STUB_COUNTS_READY" ]; do waits=$((waits + 1)); [ "$waits" -lt 5000 ] || exit 1; "${which('sleep')}" 0.001; done; fi`,
      `exec "${which('sleep')}" 0.01`,
    ].join('\n'));
    const result = runBackup({ ...countsEnv, STUB_WAIT_TICKS: ticks, STUB_COUNT_GATE: gate, STUB_COUNTS_READY: join(box.root, 'counts-acknowledged'),
      ...(timeout === undefined ? {} : { BACKUP_COUNTS_TIMEOUT_SECONDS: timeout }) });
    expect(result.status, result.stderr).toBe(status);
    if (status === 0) {
      expect(readFileSync(`${result.stdout.trim()}.counts`, 'utf8')).toBe(SOURCE_COUNTS);
    } else {
      expect(result.stderr).toContain('timed out taking the source snapshot and row counts');
      expect(published()).toEqual([]);
    }
  });

  it.each(['0', '-1', '1.5', '060', 'soon'])('rejects invalid counts timeout %s before starting a database client', (timeout) => {
    const result = runBackup({ ...withSourceCounts(), BACKUP_COUNTS_TIMEOUT_SECONDS: timeout });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('BACKUP_COUNTS_TIMEOUT_SECONDS');
    expect(readFileSync(box.log, 'utf8')).toBe('');
    expect(published()).toEqual([]);
  });

  it('reports a snapshot client lost before the initial transaction write and cleans its work directory', () => {
    const countsEnv = withSourceCounts();
    const closed = join(box.root, 'psql-closed');
    stub(box.bin, 'psql', 'exec 0<&-; : >"$STUB_PSQL_CLOSED"');
    const synchronized = join(box.root, 'synchronized-backup.sh');
    const source = readFileSync(backupScript, 'utf8');
    const anchor = '    exec 3>"${work}/snapshot-input"';
    expect(source).toContain(anchor);
    writeFileSync(synchronized, source.replace(anchor, `${anchor}\n    waits=0; until [ -e "$STUB_PSQL_CLOSED" ]; do waits=$((waits + 1)); [ "$waits" -lt 5000 ] || exit 1; "${which('sleep')}" 0.001; done`));
    const result = runBackup({ ...countsEnv, STUB_PSQL_CLOSED: closed }, synchronized);
    expect(result.status).toBe(1);
    expect(result.signal).toBeNull();
    expect(result.stderr).toContain('the source snapshot session ended before initialization; nothing was published');
    expect(published()).toEqual([]);
    expect(readdirSync(box.root).filter((name) => name.startsWith('taskoid-backup.'))).toEqual([]);
  });

  it('reports a lost snapshot session and removes temporary files after the dump', () => {
    const countsEnv = withSourceCounts();
    stub(box.bin, 'pg_dump', [
      versionLine('pg_dump'),
      'kill "$(cat "$STUB_PSQL_PID")"',
      `waits=0; until [ -e "$STUB_PSQL_CLOSED" ]; do waits=$((waits + 1)); [ "$waits" -lt 5000 ] || exit 1; "${which('sleep')}" 0.001; done`,
      'printf PGDMP-stub-payload',
    ].join('\n'));
    const result = runBackup({ ...countsEnv, STUB_PSQL_PID: join(box.root, 'psql.pid'), STUB_PSQL_CLOSED: join(box.root, 'psql-closed') });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('the source snapshot session ended; nothing was published');
    expect(published()).toEqual([]);
    expect(readdirSync(box.root).filter((name) => name.startsWith('taskoid-backup.'))).toEqual([]);
  });

  it.each([
    ['the counts query fails', { STUB_COUNTS_FAIL: '1' }],
    ['the source has no table counts', { STUB_SOURCE_COUNTS: '' }],
    ['the snapshot transaction fails to commit', { STUB_COMMIT_FAIL: '1' }],
  ])('publishes nothing when %s', (_name, extra) => {
    const result = runBackup({ ...withSourceCounts(), ...extra });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('nothing was published');
    expect(published()).toEqual([]);
  });

  it.each(['1', '2', '3'])('removes all sidecars when metadata publication fails at rename %s', (step) => {
    const result = runBackup({ ...withSourceCounts(), ...stubFailingMv(step) });
    expect(result.status).toBe(1);
    expect(published()).toEqual([]);
  });

  it('keeps metadata paired when a group stop reaches the counts rename', async () => {
    const extra = withSourceCounts();
    stub(box.bin, 'mv', [
      `"${which('mv')}" "$@"`,
      'for last in "$@"; do :; done',
      'case "$last" in *.counts) kill -TERM 0 ;; esac',
    ].join('\n'));
    const result = await runBackupInOwnGroup(extra);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('stopped after publishing');
    const artifact = published().find((name) => name.endsWith('.dump.gpg')) ?? '';
    expect(artifact).not.toBe('');
    expect(readFileSync(join(box.backups, `${artifact}.counts`), 'utf8')).toBe(SOURCE_COUNTS);
    expect(existsSync(join(box.backups, `${artifact}.sha256`))).toBe(true);
    expect(published().some((name) => name.endsWith('.partial'))).toBe(false);
  });

  it('gives two runs started in the same second distinct artifacts, so a failing run cannot touch another run\'s files', () => {
    const first = runBackup();
    const second = runBackup();
    expect(first.status, first.stderr).toBe(0);
    expect(second.status, second.stderr).toBe(0);
    expect(first.stdout.trim()).not.toBe(second.stdout.trim());
    expect(published().filter((file) => file.endsWith('.sha256'))).toHaveLength(2);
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

  it('refuses a missing or empty passphrase file and a wrong pg_dump or pg_restore major', () => {
    writeFileSync(box.passphraseFile, '');
    expect(runBackup().stderr).toContain('passphrase file is missing, unreadable or empty');
    writeFileSync(box.passphraseFile, PASSPHRASE);
    const wrongMajor = runBackup({ STUB_MAJOR: '17' });
    expect(wrongMajor.status).not.toBe(0);
    expect(wrongMajor.stderr).toContain('pg_dump major 16 is required');
    const wrongRestoreMajor = runBackup({ BACKUP_PG_MAJOR: '17', STUB_MAJOR: '17', STUB_RESTORE_MAJOR: '16' });
    expect(wrongRestoreMajor.status).not.toBe(0);
    expect(wrongRestoreMajor.stderr).toContain('pg_restore major 17 is required');
    expect(published()).toEqual([]);
  });

  it('publishes with BACKUP_PG_MAJOR=17 when pg_dump and pg_restore are 17 and rejects invalid majors before touching the database', () => {
    for (const bad of ['0', '016', '-1', 'latest']) {
      const rejected = runBackup({ BACKUP_PG_MAJOR: bad });
      expect(rejected.status, bad).toBe(1);
      expect(rejected.stderr).toContain('BACKUP_PG_MAJOR must be a whole number');
    }
    expect(readFileSync(box.log, 'utf8')).toBe('');
    const ok = runBackup({ BACKUP_PG_MAJOR: '17', STUB_MAJOR: '17' });
    expect(ok.status, ok.stderr).toBe(0);
    expect(published().filter((file) => file.endsWith('.dump.gpg'))).toHaveLength(1);
  });

  it('publishes after reclaiming space from a full backup volume (F-04)', GPG_TESTS, () => {
    const first = runBackup();
    const second = runBackup();
    expect(first.status, first.stderr).toBe(0);
    expect(second.status, second.stderr).toBe(0);
    const oldest = [first.stdout.trim(), second.stdout.trim()].sort()[0];
    expect(oldest).toBeDefined();
    if (oldest === undefined) throw new Error('missing fixture');
    // Two recent pairs represent a full volume: no artifact has expired yet.
    // Encryption fails on /backups until the oldest pair is reclaimed.
    stub(box.bin, 'gpg', [
      'output=""; previous=""',
      'for arg in "$@"; do [ "$previous" != --output ] || output="$arg"; previous="$arg"; done',
      `case "$output" in "${box.backups}"/*) [ ! -e "${oldest}" ] || { echo 'No space left on device' >&2; exit 1; } ;; esac`,
      `exec "${realGpg}" "$@"`,
    ].join('\n'));
    stub(box.bin, 'df', `printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n'; if [ -e "${oldest}" ]; then printf 'test 2097152 2097152 0 100%% /backups\\n'; else printf 'test 2097152 2068480 28672 99%% /backups\\n'; fi`);
    stub(box.bin, 'du', "printf '28672 simulated-file\\n'");
    const result = runBackup();
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(oldest)).toBe(false);
    expect(existsSync(`${oldest}.sha256`)).toBe(false);
    expect(existsSync(result.stdout.trim())).toBe(true);
    expect(published().filter((file) => file.endsWith('.dump.gpg'))).toHaveLength(2);
  });

  it('keeps the last recovery pair when the replacement cannot fit', GPG_TESTS, () => {
    const previous = runBackup();
    expect(previous.status, previous.stderr).toBe(0);
    stub(box.bin, 'df', "printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nfull 2097152 2097152 0 100%% /backups\\n'");
    const result = runBackup();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('retaining the newest previous pair');
    expect(existsSync(previous.stdout.trim())).toBe(true);
    expect(existsSync(`${previous.stdout.trim()}.sha256`)).toBe(true);
    expect(published().filter((file) => file.endsWith('.dump.gpg'))).toHaveLength(1);
    expect(published().some((file) => file.endsWith('.partial'))).toBe(false);
  });

  it('refuses capacity pruning if the newest previous checksum is damaged', GPG_TESTS, () => {
    const previous = runBackup();
    expect(previous.status, previous.stderr).toBe(0);
    writeFileSync(`${previous.stdout.trim()}.sha256`, 'broken checksum');
    stub(box.bin, 'df', "printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nfull 2097152 2097152 0 100%% /backups\\n'");
    const result = runBackup();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('refusing capacity pruning');
    expect(existsSync(previous.stdout.trim())).toBe(true);
  });

  it('keeps all history when even deleting older pairs cannot make room', GPG_TESTS, () => {
    const previous = [runBackup(), runBackup(), runBackup()];
    for (const result of previous) expect(result.status, result.stderr).toBe(0);
    stub(box.bin, 'df', "printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nfull 2097152 2097152 0 100%% /backups\\n'");
    const result = runBackup();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('nothing pruned');
    for (const backup of previous) {
      expect(existsSync(backup.stdout.trim())).toBe(true);
      expect(existsSync(`${backup.stdout.trim()}.sha256`)).toBe(true);
    }
  });

  it('does not treat an overlapping prefix as the previous recovery point', GPG_TESTS, () => {
    const previous = runBackup();
    const other = runBackup({ BACKUP_PREFIX: 'taskoid-staging' });
    expect(previous.status, previous.stderr).toBe(0);
    expect(other.status, other.stderr).toBe(0);
    stub(box.bin, 'df', "printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nfull 2097152 2097152 0 100%% /backups\\n'");
    stub(box.bin, 'du', "printf '28672 simulated-file\\n'");
    const result = runBackup();
    expect(result.status).toBe(1);
    expect(existsSync(previous.stdout.trim())).toBe(true);
    expect(existsSync(other.stdout.trim())).toBe(true);
  });

  it('does not publish a corrupted copy of a verified staged dump', GPG_TESTS, () => {
    stub(box.bin, 'cp', 'last=""; for arg in "$@"; do last="$arg"; done; printf corrupt >"$last"');
    const result = runBackup();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('differs from the verified dump');
    expect(published()).toEqual([]);
  });

  it('enforces a directory budget even when the host disk has free space', GPG_TESTS, () => {
    const previous = runBackup();
    expect(previous.status, previous.stderr).toBe(0);
    stub(box.bin, 'du', "printf '2097152 simulated-directory\\n'");
    const result = runBackup({ BACKUP_MAX_KIB: '2097152' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('nothing pruned');
    expect(existsSync(previous.stdout.trim())).toBe(true);
  });

  const seedSizedBackup = (stamp: string, suffix: string, dumpKiB: number, countsKiB: number, mtime?: Date): string => {
    mkdirSync(box.backups, { recursive: true });
    const name = `taskoid-${stamp}-${suffix}.dump.gpg`;
    const dumpPath = join(box.backups, name);
    writeFileSync(dumpPath, Buffer.alloc(dumpKiB * 1024, 0x61));
    const digest = spawnSync('sha256sum', [dumpPath], { encoding: 'utf8' }).stdout.split(' ')[0];
    writeFileSync(`${dumpPath}.sha256`, `${digest}  ${name}\n`);
    writeFileSync(`${dumpPath}.counts`, Buffer.alloc(countsKiB * 1024, 0x30));
    if (mtime !== undefined) {
      for (const file of [dumpPath, `${dumpPath}.sha256`, `${dumpPath}.counts`]) utimesSync(file, mtime, mtime);
    }
    return dumpPath;
  };

  it('measures and removes old .counts sidecars when reclaiming capacity', GPG_TESTS, () => {
    const older = seedSizedBackup('20260101T000000Z', 'Aa11Bb', 300, 300);
    const newer = seedSizedBackup('20260102T000000Z', 'Cc22Dd', 300, 300);
    const result = runBackup({ ...withSourceCounts(), BACKUP_MAX_KIB: '1720' });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(older)).toBe(false);
    expect(existsSync(`${older}.sha256`)).toBe(false);
    expect(existsSync(`${older}.counts`)).toBe(false);
    expect(existsSync(newer)).toBe(true);
    expect(existsSync(`${newer}.sha256`)).toBe(true);
    expect(existsSync(`${newer}.counts`)).toBe(true);
    expect(existsSync(result.stdout.trim())).toBe(true);
    expect(existsSync(`${result.stdout.trim()}.counts`)).toBe(true);
    expect(result.stderr).toContain('and its checksum and counts');
  });

  it('accounts for staged .counts size in the directory capacity limit', GPG_TESTS, () => {
    const existing = seedSizedBackup('20260101T000000Z', 'Aa11Bb', 300, 300);
    const largeCounts = join(box.root, 'large.counts');
    writeFileSync(largeCounts, Buffer.alloc(200 * 1024, 0x30));
    const result = runBackup({ ...withSourceCounts(), STUB_SOURCE_COUNTS_FILE: largeCounts, BACKUP_MAX_KIB: '1720' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('nothing pruned');
    expect(existsSync(existing)).toBe(true);
    expect(existsSync(`${existing}.sha256`)).toBe(true);
    expect(existsSync(`${existing}.counts`)).toBe(true);
    expect(published().filter((file) => file.endsWith('.dump.gpg'))).toHaveLength(1);
  });

  it('refuses to publish when copying staged .counts corrupts the partial', GPG_TESTS, () => {
    const countsEnv = withSourceCounts();
    stub(box.bin, 'cp', [
      'last=""; for arg in "$@"; do last="$arg"; done',
      `case "$last" in *.counts.partial) printf "corrupt\\n" >"$last" ;; *) exec "${which('cp')}" "$@" ;; esac`,
    ].join('\n'));
    const result = runBackup(countsEnv);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('publication counts copy differs from the source row counts');
    expect(published()).toEqual([]);
  });

  it('removes expired current-format .counts sets and stale .counts.partial files', GPG_TESTS, () => {
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const expired = seedSizedBackup('20260101T000000Z', 'Aa11Bb', 300, 300, tenDaysAgo);
    const stalePartial = join(box.backups, '.taskoid-20260101T000000Z-Cc22Dd.dump.gpg.counts.partial');
    writeFileSync(stalePartial, Buffer.alloc(700 * 1024, 0x30));
    utimesSync(stalePartial, twoDaysAgo, twoDaysAgo);
    const result = runBackup({ BACKUP_RETENTION_DAYS: '2', BACKUP_MAX_KIB: '1720' });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(expired)).toBe(false);
    expect(existsSync(`${expired}.sha256`)).toBe(false);
    expect(existsSync(`${expired}.counts`)).toBe(false);
    expect(existsSync(stalePartial)).toBe(false);
    expect(existsSync(result.stdout.trim())).toBe(true);
  });

  it('finishes removing the decrypted verify.dump when a second signal hits inside cleanup_run', async () => {
    const firstSignal = join(box.root, 'first-signal');
    const secondSignal = join(box.root, 'second-signal');
    stub(box.bin, 'pg_restore', [
      versionLine('pg_restore'),
      'last=""; for arg in "$@"; do last="$arg"; done',
      'if [ "$1" = --list ]; then',
      '  [ -f "$last" ] || exit 9',
      '  trap "" TERM',
      `  printf first >"${firstSignal}"`,
      '  kill -TERM 0',
      '  exit 1',
      'fi',
    ].join('\n'));
    stub(box.bin, 'gpgconf', [
      'trap "" TERM',
      `printf second >"${secondSignal}"`,
      'kill -TERM 0',
      'exit 0',
    ].join('\n'));
    const result = await runBackupInOwnGroup();
    expect(result.code).not.toBe(0);
    expect(existsSync(firstSignal)).toBe(true);
    expect(existsSync(secondSignal)).toBe(true);
    expect(readdirSync(box.root).filter((name) => name.startsWith('taskoid-backup.'))).toEqual([]);
    expect(published()).toEqual([]);
  });

  it('rotates artifacts older than the retention window and keeps the new one', () => {
    mkdirSync(box.backups);
    const stale = join(box.backups, 'taskoid-20000101T000000Z.dump.gpg');
    const unrelated = join(box.backups, 'notes.txt');
    for (const file of [stale, `${stale}.sha256`, `${stale}.counts`, unrelated]) {
      writeFileSync(file, 'old');
      utimesSync(file, new Date('2000-01-01'), new Date('2000-01-01'));
    }
    const result = runBackup({ BACKUP_RETENTION_DAYS: '2' });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(stale) || existsSync(`${stale}.sha256`) || existsSync(`${stale}.counts`)).toBe(false);
    expect(existsSync(unrelated)).toBe(true);
    expect(existsSync(result.stdout.trim())).toBe(true);
  });

  it('publishes the sidecar before the artifact and leaves no unpaired file when the artifact rename fails', () => {
    const failed = runBackup(stubFailingMv('2'));
    expect(failed.status).not.toBe(0);
    const moves = readFileSync(box.log, 'utf8').split('\n').filter((line) => line.startsWith('mv '));
    expect(moves[0]).toMatch(/\.sha256\.partial \S+\.dump\.gpg\.sha256$/);
    expect(moves[1]).toMatch(/\.dump\.gpg\.partial \S+\.dump\.gpg$/);
    expect(published()).toEqual([]);
    expect(runBackup(stubFailingMv('1')).status).not.toBe(0);
    expect(published()).toEqual([]);
  });

  const expectPairedArtifact = (): void => {
    const files = published().filter((file) => !file.startsWith('.'));
    expect(files).toHaveLength(2);
    const artifact = join(box.backups, files.find((file) => file.endsWith('.dump.gpg')) ?? '');
    const [digest] = readFileSync(`${artifact}.sha256`, 'utf8').split(/\s+/);
    expect(spawnSync('sha256sum', [artifact], { encoding: 'utf8' }).stdout.split(' ')[0]).toBe(digest);
    expect(published().some((file) => file.endsWith('.partial'))).toBe(false);
  };

  it.each([
    { step: 'the sidecar rename', target: '*.dump.gpg.sha256' },
    { step: 'the artifact rename', target: '*.dump.gpg' },
  ])('keeps the artifact and its checksum paired when a stop signal reaches the whole process group right after $step', async ({ target }) => {
    stub(box.bin, 'mv', [
      `"${which('mv')}" "$@"`,
      'for last in "$@"; do :; done',
      `case "$last" in ${target}) kill -TERM 0 ;; esac`,
    ].join('\n'));
    const result = await runBackupInOwnGroup();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('stopped after publishing');
    expectPairedArtifact();
  });

  it('keeps the pair when the artifact rename committed but mv still reported a failure', () => {
    stub(box.bin, 'mv', [`"${which('mv')}" "$@"`, 'for last in "$@"; do :; done', 'case "$last" in *.dump.gpg) exit 1 ;; esac'].join('\n'));
    const result = runBackup();
    expect(result.status, result.stderr).toBe(0);
    expectPairedArtifact();
  });

  it('removes the checksum when the sidecar rename committed but mv still reported a failure', () => {
    stub(box.bin, 'mv', [`"${which('mv')}" "$@"`, 'for last in "$@"; do :; done', 'case "$last" in *.sha256) exit 1 ;; esac'].join('\n'));
    const result = runBackup();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('nothing was published');
    expect(published()).toEqual([]);
  });

  it('keeps errexit on in loop mode: a failed publish step logs a failure, never a success', async () => {
    const stderr = await runLoopUntil(stubFailingMv('all'), (output) => output.includes('backup run failed'));
    expect(stderr).not.toMatch(/backup: published /);
    expect(published()).toEqual([]);
  });

  it.each([
    { interval: '10', expected: 'sleep 7' },
    { interval: '2', expected: 'sleep 1' },
  ])('schedules loop runs from each run start (interval $interval, a 3 s run)', async ({ interval, expected }) => {
    stub(box.bin, 'date', [
      'if [ "$1" = +%s ]; then n=$(cat "$STUB_CLOCK" 2>/dev/null || echo 0); echo $((n + 1)) >"$STUB_CLOCK"; echo $((1000 + n * 3)); exit 0; fi',
      `exec "${which('date')}" "$@"`,
    ].join('\n'));
    stub(box.bin, 'sleep', `exec "${which('sleep')}" 60`);
    await runLoopUntil({ BACKUP_INTERVAL_SECONDS: interval, STUB_CLOCK: join(box.root, 'clock') }, (_stderr, calls) => /^sleep \d+$/m.test(calls));
    expect(readFileSync(box.log, 'utf8').split('\n').filter((line) => /^sleep \d+$/.test(line))).toEqual([expected]);
    expect(published()).toContain('.last-success');
    expect(published().filter((file) => file.endsWith('.dump.gpg'))).toHaveLength(1);
  });

  it('rejects invalid configuration before touching the database', () => {
    expect(runBackup({ BACKUP_RETENTION_DAYS: '0' }).status).not.toBe(0);
    for (const interval of ['08', '0600']) {
      const loop = spawnSync('sh', [backupScript, 'loop'], {
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...baseEnv(), BACKUP_DIR: box.backups, BACKUP_PASSPHRASE_FILE: box.passphraseFile, BACKUP_INTERVAL_SECONDS: interval },
      });
      expect(loop.status, interval).toBe(1);
      expect(loop.stderr).toContain('BACKUP_INTERVAL_SECONDS must be a whole number of seconds, at least 1, without leading zeros');
    }
    expect(runBackup({ BACKUP_RETENTION_DAYS: '07' }).stderr).toContain('BACKUP_RETENTION_DAYS must be a whole number of days, at least 1, without leading zeros');
    expect(published()).toEqual([]);
    expect(runBackup({ BACKUP_PREFIX: '../escape' }).status).not.toBe(0);
    expect(spawnSync('sh', [backupScript, 'sometimes'], { encoding: 'utf8', env: baseEnv() }).status).toBe(2);
    expect(readFileSync(box.log, 'utf8')).toBe('');
  });
});

describe('restore.sh', GPG_TESTS, () => {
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
    const tooLong = `t${'a'.repeat(63)}`;
    expect(runRestore(artifact, { RESTORE_DATABASE: tooLong, RESTORE_CONFIRM: tooLong }).stderr).toContain('unsafe target database');
    const longest = `t${'a'.repeat(62)}`;
    expect(runRestore(artifact, { RESTORE_DATABASE: longest, RESTORE_CONFIRM: longest }).status).toBe(0);
    writeFileSync(box.log, '');
    expect(readFileSync(box.log, 'utf8')).not.toContain('dropdb');
  });

  it('refuses a maintenance database given as a connection string or URI before touching any database', () => {
    const artifact = backupArtifact();
    for (const maintenance of ['postgresql://u:p@10.9.9.9:5432/postgres', 'host=10.9.9.9 dbname=postgres']) {
      const result = runRestore(artifact, { RESTORE_MAINTENANCE_DB: maintenance });
      expect(result.status, maintenance).toBe(2);
      expect(result.stderr).toContain('RESTORE_MAINTENANCE_DB must be a plain database name');
      expect(result.stderr).not.toContain('10.9.9.9');
    }
    expect(readFileSync(box.log, 'utf8')).toBe('');
  });

  it('runs the drill restore against the validated server even with stale libpq overrides in the shell', () => {
    const artifact = backupArtifact();
    const drillUrl = 'postgresql://taskoid:taskoid@localhost:46354/taskoid_dr_restore';
    const stale = { PGHOSTADDR: '10.9.9.9', PGSERVICE: 'prod', RESTORE_MAINTENANCE_DB: 'postgresql://u:p@10.9.9.9:5432/postgres' };
    const result = runRestore(artifact, { ...stale, ...drillRestoreEnv(drillUrl, box.passphraseFile, box.root) });
    expect(result.status, result.stderr).toBe(0);
    const calls = readFileSync(box.log, 'utf8');
    expect(calls).toContain('dropdb --maintenance-db postgres --force --if-exists taskoid_dr_restore');
    expect(calls).toContain('createdb --maintenance-db postgres taskoid_dr_restore');
    const childEnv = readFileSync(box.envLog, 'utf8');
    expect(childEnv).not.toMatch(/^(PGHOSTADDR|PGSERVICE)=/m);
    expect(childEnv).toMatch(/^PGHOST=localhost$/m);
    expect(childEnv).not.toContain('10.9.9.9');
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

  it('refuses an OpenPGP message that decrypts without an integrity-protected encrypted packet', () => {
    const stored = join(box.root, 'taskoid-stored.dump.gpg');
    const store = spawnSync(realGpg, ['--batch', '--quiet', '--store', '--output', stored], { input: 'PGDMP-stub-payload', env: { ...baseEnv(), GNUPGHOME: mkdtempSync(join(box.root, 'gnupg-')) } });
    expect(store.status, String(store.stderr)).toBe(0);
    const digest = spawnSync('sha256sum', [stored], { encoding: 'utf8' }).stdout.split(' ')[0] ?? '';
    writeFileSync(`${stored}.sha256`, `${digest}  taskoid-stored.dump.gpg\n`);
    const result = runRestore(stored);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('not an integrity-protected GPG-encrypted artifact');
    expect(readFileSync(box.log, 'utf8')).not.toContain('dropdb');
  });

  it('validates RESTORE_PG_MAJOR, client major and target server major before dropping the database', () => {
    const artifact = backupArtifact();
    for (const bad of ['0', '017', '-1', 'latest']) {
      const invalid = runRestore(artifact, { RESTORE_PG_MAJOR: bad });
      expect(invalid.status, bad).toBe(2);
      expect(invalid.stderr).toContain('RESTORE_PG_MAJOR must be a whole number');
    }
    expect(readFileSync(box.log, 'utf8')).toBe('');

    const wrongClient = runRestore(artifact, { RESTORE_PG_MAJOR: '17', STUB_MAJOR: '16', STUB_SERVER_VERSION_NUM: '170012' });
    expect(wrongClient.status).toBe(1);
    expect(wrongClient.stderr).toContain("restore requires PostgreSQL client major 17; found '16'");
    expect(readFileSync(box.log, 'utf8')).not.toContain('dropdb');

    writeFileSync(box.log, '');
    const wrongServer = runRestore(artifact, { RESTORE_PG_MAJOR: '17', STUB_MAJOR: '17', STUB_SERVER_VERSION_NUM: '160016' });
    expect(wrongServer.status).toBe(1);
    expect(wrongServer.stderr).toContain("restore requires PostgreSQL server major 17; found '16'");
    expect(readFileSync(box.log, 'utf8')).not.toContain('dropdb');

    writeFileSync(box.log, '');
    const unreadableServer = runRestore(artifact, { RESTORE_PG_MAJOR: '17', STUB_MAJOR: '17', STUB_SERVER_VERSION_FAIL: '1' });
    expect(unreadableServer.status).toBe(1);
    expect(unreadableServer.stderr).toContain('cannot read target PostgreSQL server version');
    expect(readFileSync(box.log, 'utf8')).not.toContain('dropdb');

    writeFileSync(box.log, '');
    const sharedJobName = join(box.root, 'taskoid--20261229T000000Z.dump.gpg');
    writeFileSync(sharedJobName, readFileSync(artifact));
    const digest = spawnSync('sha256sum', [sharedJobName], { encoding: 'utf8' }).stdout.split(' ')[0] ?? '';
    writeFileSync(`${sharedJobName}.sha256`, `${digest}  taskoid--20261229T000000Z.dump.gpg\n`);
    const ok17 = runRestore(sharedJobName, { RESTORE_PG_MAJOR: '17', STUB_MAJOR: '17', STUB_SERVER_VERSION_NUM: '170012' });
    expect(ok17.status, ok17.stderr).toBe(0);
    expect(readFileSync(box.log, 'utf8')).toContain('restored-payload PGDMP-stub-payload');
  });
});

describe('restore.sh in compose mode', GPG_TESTS, () => {
  const services = ['postgres', 'app', 'caddy', 'backup', 'backup-offsite'];
  let composeLog: string;
  beforeEach(() => {
    composeLog = join(box.root, 'docker-compose-files.log');
    writeFileSync(composeLog, '');
    stub(box.bin, 'docker', [
      'printf "%s\\t%s\\n" "${COMPOSE_FILE:-}" "$*" >>"$STUB_COMPOSE_LOG"',
      'case "$*" in',
      `  *" config --format json postgres") printf '{\\n  "services": {\\n    "postgres": {\\n      "image": "%s",\\n      "environment": {\\n        "POSTGRES_DB": "%s",\\n        "POSTGRES_USER": "taskoid"\\n      }\\n    }\\n  }\\n}\\n' "\${STUB_COMPOSE_IMAGE:-postgres:16}" "\${STUB_COMPOSE_DB:-taskoid}" ;;`,
      `  *" config --services") printf '%s\\n' ${services.join(' ')} ;;`,
      '  *" exec -T postgres sh -eu -c "*server_version_num*) if [ -n "${STUB_SERVER_VERSION_FAIL:-}" ]; then exit 2; fi; printf "%s\\n" "${STUB_SERVER_VERSION_NUM:-${STUB_CONTAINER_MAJOR:-16}0009}" ;;',
      `  *" exec -T postgres sh -eu -c "*POSTGRES_DB*) printf '%s' "\${STUB_RUNNING_DB:-taskoid}" ;;`,
      `  *" exec -T postgres sh -eu -c "*POSTGRES_USER*) printf taskoid ;;`,
      '  *" exec -T postgres pg_restore --version") echo "pg_restore (PostgreSQL) ${STUB_CONTAINER_MAJOR:-16}.9" ;;',
      '  *" exec -T postgres pg_restore "*) cat >/dev/null ;;',
      'esac',
    ].join('\n'));
  });

  const composeArtifact = (): string => {
    const result = runBackup();
    expect(result.status, result.stderr).toBe(0);
    writeFileSync(box.log, '');
    writeFileSync(composeLog, '');
    return result.stdout.trim();
  };
  const runComposeRestore = (dump: string, env: NodeJS.ProcessEnv) =>
    runRestore(dump, { RESTORE_MODE: 'compose', RESTORE_DATABASE: '', STUB_COMPOSE_LOG: composeLog, ...env });
  const dockerCalls = (): string[] => readFileSync(box.log, 'utf8').split('\n').filter((line) => line.startsWith('docker '));
  const recordedComposeFiles = (): string[] =>
    readFileSync(composeLog, 'utf8').split('\n').filter(Boolean).map((line) => line.split('\t')[0] ?? '');

  it('confirms the configured database before any state-changing Docker call', () => {
    const artifact = composeArtifact();
    const result = runComposeRestore(artifact, { RESTORE_CONFIRM: 'restore-taskoid' });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("RESTORE_CONFIRM must equal the target database name 'taskoid'");
    expect(dockerCalls()).toHaveLength(1);
    expect(dockerCalls()[0]).toMatch(/ config --format json postgres$/);
    const unsafe = runComposeRestore(artifact, { STUB_COMPOSE_DB: 'postgres', RESTORE_CONFIRM: 'postgres' });
    expect(unsafe.stderr).toContain('unsafe target database');
    expect(dockerCalls().some((call) => / (up|stop|exec) /.test(call))).toBe(false);
  });

  it('waits for Postgres over TCP, then stops the services and restores into the confirmed database', () => {
    const artifact = composeArtifact();
    const result = runComposeRestore(artifact, { RESTORE_CONFIRM: 'taskoid' });
    expect(result.status, result.stderr).toBe(0);
    const calls = dockerCalls();
    const order = [/ config --format json postgres$/, / up -d postgres$/, / exec -T postgres sh -c pg_isready -h 127\.0\.0\.1 -p 5432 /, / stop app$/, / exec -T postgres dropdb .* taskoid$/, / exec -T postgres createdb /, / exec -T postgres pg_restore --username taskoid --dbname taskoid /];
    let cursor = 0;
    for (const step of order) {
      const at = calls.findIndex((call, index) => index >= cursor && step.test(call));
      expect(at, `${String(step)} in\n${calls.join('\n')}`).toBeGreaterThanOrEqual(cursor);
      cursor = at;
    }
  });

  it('stops when the running service uses another database than the configured one', () => {
    const artifact = composeArtifact();
    const result = runComposeRestore(artifact, { RESTORE_CONFIRM: 'taskoid', STUB_RUNNING_DB: 'other' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("uses database 'other'");
    expect(dockerCalls().some((call) => / (stop|exec -T postgres dropdb) /.test(call))).toBe(false);
  });

  it('passes COMPOSE_FILE to every docker call (including paths containing colons) and rejects invalid COMPOSE_FILE values', () => {
    const artifact = composeArtifact();
    const composeDirWithColon = join(box.root, 'repo:with:colon');
    mkdirSync(composeDirWithColon);
    writeFileSync(join(composeDirWithColon, 'docker-compose.prod.yml'), 'services: {}\n');
    writeFileSync(join(composeDirWithColon, 'docker-compose.pg17.yml'), 'services: {}\n');

    const expectedComposeFile = 'docker-compose.prod.yml:docker-compose.pg17.yml';
    const ok17 = runComposeRestore(artifact, {
      COMPOSE_DIR: composeDirWithColon,
      COMPOSE_FILE: expectedComposeFile,
      RESTORE_CONFIRM: 'taskoid',
      RESTORE_PG_MAJOR: '17',
      STUB_COMPOSE_IMAGE: 'postgres:17',
      STUB_CONTAINER_MAJOR: '17',
    });
    expect(ok17.status, ok17.stderr).toBe(0);
    const seenFiles = recordedComposeFiles();
    expect(seenFiles.length).toBeGreaterThanOrEqual(10);
    for (const seen of seenFiles) expect(seen).toBe(expectedComposeFile);
    expect(dockerCalls().some((call) => / exec -T postgres pg_restore --username taskoid --dbname taskoid /.test(call))).toBe(true);

    writeFileSync(box.log, '');
    writeFileSync(composeLog, '');
    const missingFile = runComposeRestore(artifact, {
      COMPOSE_FILE: 'docker-compose.prod.yml:does-not-exist.yml',
      RESTORE_CONFIRM: 'taskoid',
    });
    expect(missingFile.status).toBe(2);
    expect(missingFile.stderr).toContain('the compose file does not exist');
    expect(dockerCalls()).toEqual([]);

    const emptyEntry = runComposeRestore(artifact, {
      COMPOSE_FILE: 'docker-compose.prod.yml:',
      RESTORE_CONFIRM: 'taskoid',
    });
    expect(emptyEntry.status).toBe(2);
    expect(emptyEntry.stderr).toContain('COMPOSE_FILE must not contain an empty entry');
    expect(dockerCalls()).toEqual([]);

    const badSep = runComposeRestore(artifact, {
      COMPOSE_PATH_SEPARATOR: '::',
      RESTORE_CONFIRM: 'taskoid',
    });
    expect(badSep.status).toBe(2);
    expect(badSep.stderr).toContain('COMPOSE_PATH_SEPARATOR must be a single character');
    expect(dockerCalls()).toEqual([]);
  });

  it('refuses before any container action when .env sets COMPOSE_FILE without shell COMPOSE_FILE or when the configured image major mismatches', () => {
    const artifact = composeArtifact();
    const composeDir = join(box.root, 'dotenv-repo');
    mkdirSync(composeDir);
    writeFileSync(join(composeDir, 'docker-compose.prod.yml'), 'services: {}\n');
    writeFileSync(join(composeDir, 'docker-compose.pg17.yml'), 'services: {}\n');
    writeFileSync(join(composeDir, '.env'), 'POSTGRES_DB=taskoid\nCOMPOSE_FILE=docker-compose.prod.yml:docker-compose.pg17.yml\n');

    const dotenvOnly = runComposeRestore(artifact, {
      COMPOSE_DIR: composeDir,
      RESTORE_CONFIRM: 'taskoid',
    });
    expect(dotenvOnly.status).toBe(2);
    expect(dotenvOnly.stderr).toContain("COMPOSE_FILE='docker-compose.prod.yml:docker-compose.pg17.yml'");
    expect(dockerCalls()).toEqual([]);

    writeFileSync(box.log, '');
    const imageMismatch17 = runComposeRestore(artifact, {
      COMPOSE_DIR: composeDir,
      COMPOSE_FILE: 'docker-compose.prod.yml:docker-compose.pg17.yml',
      RESTORE_CONFIRM: 'taskoid',
      STUB_COMPOSE_IMAGE: 'postgres:17',
    });
    expect(imageMismatch17.status).toBe(2);
    expect(imageMismatch17.stderr).toContain("configured postgres image 'postgres:17' is PostgreSQL 17, not RESTORE_PG_MAJOR=16");
    expect(dockerCalls().some((call) => / (up|stop|exec) /.test(call))).toBe(false);

    writeFileSync(box.log, '');
    const plainDir = join(box.root, 'plain-repo');
    mkdirSync(plainDir);
    writeFileSync(join(plainDir, 'docker-compose.prod.yml'), 'services: {}\n');
    const imageMismatch16 = runComposeRestore(artifact, {
      COMPOSE_DIR: plainDir,
      COMPOSE_FILE: 'docker-compose.prod.yml',
      RESTORE_CONFIRM: 'taskoid',
      RESTORE_PG_MAJOR: '17',
      STUB_COMPOSE_IMAGE: 'postgres:16',
    });
    expect(imageMismatch16.status).toBe(2);
    expect(imageMismatch16.stderr).toContain("configured postgres image 'postgres:16' is PostgreSQL 16, not RESTORE_PG_MAJOR=17");
    expect(dockerCalls().some((call) => / (up|stop|exec) /.test(call))).toBe(false);
  });

  const shells = existsSync('/bin/dash') ? ['sh', '/bin/dash'] : ['sh'];

  it.each(shells)('enforces .env COMPOSE_FILE conflicts, COMPOSE_ENV_FILES, colon/BOM/comment forms and fail-closed parsing under %s', (shellBin) => {
    const artifact = composeArtifact();
    const composeDir = join(box.root, `dotenv-${shellBin.replace(/\W+/g, '_')}`);
    mkdirSync(composeDir);
    writeFileSync(join(composeDir, 'docker-compose.prod.yml'), 'services: {}\n');
    writeFileSync(join(composeDir, 'docker-compose.pg17.yml'), 'services: {}\n');
    const both = 'docker-compose.prod.yml:docker-compose.pg17.yml';
    const runWithShell = (env: NodeJS.ProcessEnv) =>
      spawnSync(shellBin, [restoreScript, artifact], {
        encoding: 'utf8',
        env: {
          ...baseEnv(),
          PASSPHRASE_FILE: box.passphraseFile,
          RESTORE_MODE: 'compose',
          RESTORE_CONFIRM: 'taskoid',
          COMPOSE_DIR: composeDir,
          STUB_COMPOSE_LOG: composeLog,
          ...env,
        },
      });

    // Conflicting shell COMPOSE_FILE against .env (N4)
    writeFileSync(join(composeDir, '.env'), `POSTGRES_DB=taskoid\nCOMPOSE_FILE=${both}\n`);
    writeFileSync(box.log, '');
    const conflict = runWithShell({ COMPOSE_FILE: 'docker-compose.prod.yml' });
    expect(conflict.status).toBe(2);
    expect(conflict.stderr).toContain('differs from shell');
    expect(dockerCalls()).toEqual([]);

    // COMPOSE_ENV_FILES set (N9)
    writeFileSync(box.log, '');
    const envFiles = runWithShell({ COMPOSE_FILE: both, COMPOSE_ENV_FILES: '/tmp/other.env' });
    expect(envFiles.status).toBe(2);
    expect(envFiles.stderr).toContain('COMPOSE_ENV_FILES is not supported');
    expect(dockerCalls()).toEqual([]);

    // Colon form, UTF-8 BOM, and trailing # comment (N4 + N9)
    const parseableForms: ReadonlyArray<readonly [string, Buffer]> = [
      ['colon form', Buffer.from(`POSTGRES_DB=taskoid\nCOMPOSE_FILE: ${both}\n`, 'utf8')],
      ['UTF-8 BOM', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`COMPOSE_FILE=${both}\n`, 'utf8')])],
      ['trailing comment', Buffer.from(`COMPOSE_FILE=${both} # way-back pg17\n`, 'utf8')],
      ['quoted with trailing comment', Buffer.from(`COMPOSE_FILE="${both}" # way-back pg17\r\n`, 'utf8')],
    ];
    for (const [label, content] of parseableForms) {
      writeFileSync(join(composeDir, '.env'), content);
      writeFileSync(box.log, '');
      const missingShell = runWithShell({});
      expect(missingShell.status, `${label} missing shell`).toBe(2);
      expect(missingShell.stderr, `${label} missing shell`).toContain(`COMPOSE_FILE='${both}'`);
      expect(dockerCalls(), `${label} missing shell`).toEqual([]);

      writeFileSync(box.log, '');
      const wrongShell = runWithShell({ COMPOSE_FILE: 'docker-compose.prod.yml' });
      expect(wrongShell.status, `${label} wrong shell`).toBe(2);
      expect(wrongShell.stderr, `${label} wrong shell`).toContain('differs from shell');
      expect(dockerCalls(), `${label} wrong shell`).toEqual([]);

      writeFileSync(box.log, '');
      const matchingShell = runWithShell({
        COMPOSE_FILE: both,
        RESTORE_PG_MAJOR: '17',
        STUB_COMPOSE_IMAGE: 'postgres:17',
        STUB_CONTAINER_MAJOR: '17',
      });
      expect(matchingShell.status, `${label} matching shell: ${matchingShell.stderr}`).toBe(0);
      expect(dockerCalls().some((call) => / exec -T postgres pg_restore /.test(call)), `${label} matching shell`).toBe(true);
    }

    // Fail closed on any uncertain COMPOSE_FILE line (N9)
    const uncertainForms: ReadonlyArray<readonly [string, string]> = [
      ['unclosed quote', `COMPOSE_FILE="${both}\n`],
      ['variable interpolation', 'COMPOSE_FILE=${OTHER_COMPOSE}\n'],
      ['extra token after closing quote', `COMPOSE_FILE="${both}" extra\n`],
      ['missing separator', 'COMPOSE_FILE\n'],
      ['uncertain line before valid line', `COMPOSE_FILE="${both}\nCOMPOSE_FILE=${both}\n`],
    ];
    for (const [label, content] of uncertainForms) {
      writeFileSync(join(composeDir, '.env'), content);
      writeFileSync(box.log, '');
      const refused = runWithShell({ COMPOSE_FILE: both, RESTORE_PG_MAJOR: '17', STUB_COMPOSE_IMAGE: 'postgres:17', STUB_CONTAINER_MAJOR: '17' });
      expect(refused.status, label).toBe(2);
      expect(refused.stderr, label).toContain('cannot verify');
      expect(dockerCalls(), label).toEqual([]);
    }
  });

  it('enforces container client, server major and unreadable server version before stopping services or dropping the database', () => {
    const artifact = composeArtifact();
    const clientMismatch = runComposeRestore(artifact, {
      RESTORE_CONFIRM: 'taskoid',
      RESTORE_PG_MAJOR: '17',
      STUB_COMPOSE_IMAGE: 'postgres@sha256:deadbeef',
      STUB_CONTAINER_MAJOR: '16',
    });
    expect(clientMismatch.status).toBe(1);
    expect(clientMismatch.stderr).toContain("restore requires PostgreSQL client major 17; found '16'");
    expect(dockerCalls().some((call) => / (stop|exec -T postgres dropdb) /.test(call))).toBe(false);

    writeFileSync(box.log, '');
    const serverMismatch = runComposeRestore(artifact, {
      RESTORE_CONFIRM: 'taskoid',
      RESTORE_PG_MAJOR: '17',
      STUB_COMPOSE_IMAGE: 'postgres:17',
      STUB_CONTAINER_MAJOR: '17',
      STUB_SERVER_VERSION_NUM: '160016',
    });
    expect(serverMismatch.status).toBe(1);
    expect(serverMismatch.stderr).toContain("restore requires PostgreSQL server major 17; found '16'");
    expect(dockerCalls().some((call) => / (stop|exec -T postgres dropdb) /.test(call))).toBe(false);

    writeFileSync(box.log, '');
    const unreadableServer = runComposeRestore(artifact, {
      RESTORE_CONFIRM: 'taskoid',
      RESTORE_PG_MAJOR: '17',
      STUB_COMPOSE_IMAGE: 'postgres:17',
      STUB_CONTAINER_MAJOR: '17',
      STUB_SERVER_VERSION_FAIL: '1',
    });
    expect(unreadableServer.status).toBe(1);
    expect(unreadableServer.stderr).toContain('cannot read target PostgreSQL server version');
    expect(dockerCalls().some((call) => / (stop|exec -T postgres dropdb) /.test(call))).toBe(false);
  });
});

describe('offsite.sh', () => {
  const runOffsite = (env: NodeJS.ProcessEnv) =>
    spawnSync('sh', [offsiteScript], {
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...baseEnv(), BACKUP_DIR: box.backups, S3_BUCKET: 'bucket', RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID: 'id', RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY: 'key', ...env },
    });

  beforeEach(() => {
    stub(box.bin, 'rclone', 'exit 0');
  });

  it('refuses an interval below one second before copying anything', () => {
    for (const interval of ['0', 'soon', '08', '0600']) {
      const result = runOffsite({ BACKUP_INTERVAL_SECONDS: interval });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('BACKUP_INTERVAL_SECONDS must be a whole number of seconds, at least 1');
    }
    expect(readFileSync(box.log, 'utf8')).toBe('');
  });

  it('refuses to run without the bucket credentials from its own env file', () => {
    const result = runOffsite({ RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY: '' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('the S3 credentials are missing');
    expect(readFileSync(box.log, 'utf8')).toBe('');
  });
});

describe('backup secrets stay out of the app and the Docker build context', () => {
  const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8');

  it('excludes every root-anchored git-ignored directory from the Docker build context', () => {
    const ignoredDirs = read('.gitignore').split('\n').flatMap((line) => /^\/([\w.-]+)\/$/.exec(line.trim())?.slice(1) ?? []);
    expect(ignoredDirs).toEqual(expect.arrayContaining(['secrets', 'backups']));
    const dockerignore = new Set(read('.dockerignore').split('\n').map((line) => line.trim().replace(/^\//, '').replace(/\/$/, '')));
    for (const dir of ignoredDirs) expect(dockerignore, dir).toContain(dir);
  });

  it('keeps the offsite bucket credentials out of .env, which the app loads whole', () => {
    expect(read('.env.example')).not.toMatch(/^#?\s*BACKUP_S3_\w*(ACCESS_KEY_ID|SECRET_ACCESS_KEY)=/m);
    const compose = read('docker-compose.prod.yml');
    expect(compose).not.toMatch(/\$\{BACKUP_S3_\w*(ACCESS_KEY_ID|SECRET_ACCESS_KEY)/);
    expect(compose).toMatch(/path: \$\{BACKUP_S3_ENV_FILE:-\.\/secrets\/backup-offsite\.env\}/);
  });
});

describe('backup scripts never put a passphrase on a command line', () => {
  const sources = ['ops/backup/backup.sh', 'ops/backup/restore.sh', 'ops/backup/cronjob.yaml', 'docker-compose.prod.yml', 'docker-compose.pg17.yml'];

  it.each(sources)('%s reads the passphrase only through --passphrase-file', (rel) => {
    const source = readFileSync(join(repoRoot, rel), 'utf8');
    expect(source).not.toMatch(/--passphrase(?!-file)/);
    expect(source).not.toMatch(/PASSPHRASE\s*[:=]\s*["']?\$\(/);
    expect(source).not.toMatch(/set\s+-[a-z]*x/);
    if (/\bgpg\b/.test(source)) expect(source).toContain('--passphrase-file');
  });
});
