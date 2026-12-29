import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { setImmediate as letVitestReport } from 'node:timers/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const yaml = z.object({ parse: z.custom<(source: string) => unknown>((value) => typeof value === 'function') })
  .parse(createRequire(createRequire(import.meta.url).resolve('knip'))('yaml'));

const repoRoot = join(import.meta.dirname, '..');
const which = (name: string): string => spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
const realSleep = which('sleep');
const realMktemp = which('mktemp');
const realRm = which('rm');
const realTr = which('tr');
const lifecycleShells = ['sh', ...['dash', '/bin/bash'].filter((shell) => which(shell) !== '')];
const bashShells = [...new Set([which('bash'), '/bin/bash'].filter((shell) => shell !== '' && existsSync(shell)))];
const SUBSHELL_LOCALE_ASSIGNMENT = /^\++SUB=[1-9]\d*:(?:LC_[A-Z_]+|LANG)=/m;
const lifecycleSignals = ['HUP', 'INT', 'TERM'];
const DIGEST = `sha256:${'ab12'.repeat(16)}`;
const INITIAL_SHA = '0123456789abcdef0123456789abcdef01234567';
let RELEASE_SHA = INITIAL_SHA;
const ARTIFACT = 'taskoid-20261219T030000Z-a1b2c3.dump.gpg';

interface Sandbox {
  root: string;
  bin: string;
  log: string;
  stdin: string;
}

let box: Sandbox;

const stub = (name: string, body: string): void => {
  const path = join(box.bin, name);
  writeFileSync(path, `#!/bin/sh\nprintf '%s %s\\n' "${name}" "$*" >>"$STUB_LOG"\n${body}\n`);
  chmodSync(path, 0o755);
};

const KUBECTL_STUB = [
  'last=""; for arg in "$@"; do last="$arg"; done',
  'case " $* " in',
  '  *" kustomize "*)',
  '    [ -z "${STUB_RENDER_FAIL:-}" ] || exit 1',
  '    part="$(basename "$last")"',
  '    printf \'apiVersion: v1\\nkind: ConfigMap\\nmetadata:\\n  name: %s\\n  annotations:\\n    taskoid/config-revision: <CONFIG_REVISION>\\n\' "$part"',
  '    printf \'data:\\n  image: ghcr.io/coderoadpl/taskoid@sha256:<APP_DIGEST>\\n  sha: <RELEASE_SHA>\\n  host: <TASKOID_HOST>\\n\'',
  '    printf \'%s\' "${STUB_RENDER_EXTRA:-}" ;;',
  `  *" port-forward "*) exec "${realSleep}" 30 ;;`,
  '  *" get secret taskoid-tailscale-state "*) exit 1 ;;',
  '  *" get secret "*) printf \'%s\' "${STUB_SECRET_BASE64:-}" ;;',
  '  *" get deployment "*) printf \'%s\' "${STUB_REPLICAS:-}" ;;',
  '  *" apply "* | *" create "* | *" exec "*) cat >>"$STUB_STDIN" ;;',
  'esac',
].join('\n');

beforeEach(() => {
  const root = realpathSync(mkdtempSync('/tmp/taskoid-k8s-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  box = { root, bin, log: join(root, 'calls.log'), stdin: join(root, 'stdin.log') };
  writeFileSync(box.log, '');
  writeFileSync(box.stdin, '');
  stub('kubectl', KUBECTL_STUB);
  stub('sleep', `exec "${realSleep}" 0.05`);
});

afterEach(async () => {
  rmSync(box.root, { recursive: true, force: true });
  await letVitestReport();
});

const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  PATH: `${box.bin}:${process.env['PATH'] ?? ''}`,
  HOME: box.root,
  TMPDIR: box.root,
  STUB_LOG: box.log,
  STUB_STDIN: box.stdin,
  ...extra,
});

interface Outcome {
  status: number | null;
  stdout: string;
  stderr: string;
}

const errorCodeOf = (error: Error | undefined): string => {
  if (error === undefined) return 'none';
  if ('code' in error && typeof error.code === 'string') return error.code;
  return error.message;
};

const withTerminationDiagnostic = (
  script: string, stderr: string, signal: NodeJS.Signals | null, error: Error | undefined, elapsedMs: number,
): string => {
  if (signal === null && error === undefined) return stderr;
  const name = script.split('/').at(-1) ?? script;
  const line = `[process ${name} signal=${signal ?? 'none'} error=${errorCodeOf(error)} elapsed=${Math.round(elapsedMs)}ms]\n`;
  return stderr === '' || stderr.endsWith('\n') ? `${stderr}${line}` : `${stderr}\n${line}`;
};

const run = (script: string, args: string[], extra: Record<string, string> = {}, cwd = box.root, shell = 'sh', timeout = 20_000): Outcome => {
  const started = performance.now();
  const result = spawnSync(shell, [script, ...args], { encoding: 'utf8', env: env(extra), cwd, timeout });
  const stderr = withTerminationDiagnostic(script, result.stderr ?? '', result.signal, result.error, performance.now() - started);
  return { status: result.status, stdout: result.stdout ?? '', stderr };
};

const runInProcessGroup = (script: string, args: string[], extra: Record<string, string>, cwd: string, shell: string, mask = '077', timeout = 20_000): Promise<Outcome> =>
  new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(shell, ['-c', 'umask "$1"; shift; export STUB_PGID=$$; exec "$@"', 'operator-group', mask, shell, script, ...args], {
      env: env(extra), cwd, detached: true, timeout, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (data: string) => { stdout += data; });
    child.stderr.setEncoding('utf8').on('data', (data: string) => { stderr += data; });
    child.once('error', reject);
    child.once('close', (status, signal) => {
      resolve({ status, stdout, stderr: withTerminationDiagnostic(script, stderr, signal, undefined, performance.now() - started) });
    });
  });

// Inject the signal immediately before the first EXIT-handler command. This
// makes the otherwise tiny scheduling window deterministic, without sleeps.
const signalAtExitBoundary = (script: string, late = false): void => {
  stub('exit-boundary', '[ ! -e "$STUB_STDIN.signal" ] || exit 0; kill -s TERM "$1" || exit 9; printf sent >"$STUB_STDIN.signal"');
  const source = readFileSync(script, 'utf8');
  const instrumented = late
    ? source.replace('on_exit() {\n', () => 'on_exit() {\n  exit-boundary "$$"\n')
    : source.replace("trap 'trap", () => "trap 'exit-boundary \"$$\"; trap");
  expect(instrumented).not.toBe(source);
  writeFileSync(script, instrumented);
};

const interruptCreation = (creation: number, signal: string): void => {
  stub('mktemp', [
    'count=0',
    '[ ! -f "$STUB_STDIN.mktemp" ] || read -r count <"$STUB_STDIN.mktemp"',
    'count=$((count + 1))',
    'printf \'%s\\n\' "$count" >"$STUB_STDIN.mktemp"',
    `created="$("${realMktemp}" "$@")" || exit $?`,
    `if [ "$count" -eq ${creation} ]; then kill -s ${signal} -- "-$STUB_PGID" || exit 9; printf sent >"$STUB_STDIN.signal"; fi`,
    'printf "%s\\n" "$created"',
  ].join('\n'));
};

const interruptCleanup = (prefix: string, signal: string): void => {
  stub('rm', [
    `case " $* " in *"$TMPDIR/${prefix}."*) kill -s ${signal} -- "-$STUB_PGID" || exit 9; printf sent >"$STUB_STDIN.signal" ;; esac`,
    `exec "${realRm}" "$@"`,
  ].join('\n'));
};

const calls = (): string[] => readFileSync(box.log, 'utf8').split('\n').filter((line) => line !== '');
const base64 = (value: string): string => Buffer.from(value).toString('base64');
const secretSchema = z.object({
  kind: z.literal('Secret'),
  type: z.string(),
  metadata: z.object({ name: z.string(), namespace: z.string() }),
  data: z.record(z.string(), z.string()).default({}),
});
const appliedSecrets = (): z.infer<typeof secretSchema>[] =>
  readFileSync(box.stdin, 'utf8').split('\n').filter((line) => line !== '').map((line) => secretSchema.parse(JSON.parse(line)));
const decoded = (secret: z.infer<typeof secretSchema> | undefined, key: string): string =>
  Buffer.from(secret?.data[key] ?? '', 'base64').toString('utf8');

const k8sScript = (name: string): string => join(repoRoot, 'ops/k8s/scripts', name);

describe('promote.sh', { timeout: 20_000 }, () => {
  const GIT_ENV = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Promoter',
    GIT_AUTHOR_EMAIL: 'promoter@example.test',
    GIT_COMMITTER_NAME: 'Promoter',
    GIT_COMMITTER_EMAIL: 'promoter@example.test',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'gpg.program',
    GIT_CONFIG_KEY_1: 'user.signingkey',
    GIT_CONFIG_VALUE_1: 'TESTKEY',
  };
  let source: string;
  let target: string;
  let remote: string;
  let params: string;
  let promote: string;

  const gitEnv = (): Record<string, string> => ({ ...GIT_ENV, GIT_CONFIG_VALUE_0: join(box.bin, 'signer') });
  const git = (cwd: string, ...args: string[]): string => {
    const result = spawnSync('git', args, { encoding: 'utf8', env: env(gitEnv()), cwd });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const promoteWith = (args: string[], extra: Record<string, string> = {}, cwd = target, shell = 'sh'): Outcome =>
    run(promote, args.map((arg) => arg === INITIAL_SHA ? RELEASE_SHA : arg), { ...gitEnv(), ...extra }, cwd, shell);
  const required = (): string[] => ['--digest', DIGEST, '--sha', RELEASE_SHA, '--params', params];
  const standard = (): string[] => [...required(), '--auth-stage', 'baseline'];
  const rejectPushes = (before = ''): void => {
    const hook = join(remote, 'hooks/pre-receive');
    mkdirSync(join(remote, 'hooks'), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\n${before}\nexit 1\n`);
    chmodSync(hook, 0o755);
  };
  const acceptPushes = (): void => rmSync(join(remote, 'hooks/pre-receive'));
  const remoteMain = (): string => git(remote, 'rev-parse', 'refs/heads/main');
  const commitFile = (path: string): string => {
    mkdirSync(join(target, path, '..'), { recursive: true });
    writeFileSync(join(target, path), 'kind: ConfigMap\n');
    git(target, 'add', '--', path);
    git(target, 'commit', '--quiet', '--no-gpg-sign', '--message', `add ${path}`);
    return git(target, 'rev-parse', 'HEAD');
  };
  const kustomized = (): (string | undefined)[] => calls().filter((line) => line.startsWith('kubectl kustomize')).map((line) => line.split('/').at(-1));
  const rendered = (part: string, file = 'manifests.yaml'): string => readFileSync(join(target, 'clusters/prod-1/taskoid', part, file), 'utf8');

  beforeEach(() => {
    stub('signer', 'cat >/dev/null\ncase " $* " in *" --verify "*) printf \'\\n[GNUPG:] GOODSIG TESTKEY Promoter\\n\'; exit "${STUB_VERIFY_STATUS:-0}" ;; esac\nprintf \'[GNUPG:] SIG_CREATED D 1 8 00 0 TESTKEY\\n\' >&2\nprintf \'%s\\n\' \'-----BEGIN PGP SIGNATURE-----\' \'\' \'c3R1Yg==\' \'-----END PGP SIGNATURE-----\'');
    source = join(box.root, 'source');
    target = join(box.root, 'target');
    remote = join(box.root, 'remote.git');
    params = join(box.root, 'params.env');
    for (const dir of ['ops/k8s', 'ops/backup']) cpSync(join(repoRoot, dir), join(source, dir), { recursive: true });
    mkdirSync(join(source, 'scripts'));
    cpSync(join(repoRoot, 'scripts/promote-render.ts'), join(source, 'scripts/promote-render.ts'));
    symlinkSync(join(repoRoot, 'node_modules'), join(source, 'node_modules'), 'dir');
    stub('gh', 'exit 0');
    promote = join(source, 'ops/k8s/scripts/promote.sh');
    git(source, 'init', '--quiet', '--initial-branch', 'main');
    git(source, 'add', '--all');
    git(source, 'commit', '--quiet', '--no-gpg-sign', '--message', 'source');
    RELEASE_SHA = git(source, 'rev-parse', 'HEAD');
    git(box.root, 'init', '--quiet', '--bare', '--initial-branch', 'main', remote);
    mkdirSync(target);
    git(target, 'init', '--quiet', '--initial-branch', 'main');
    git(target, 'remote', 'add', 'origin', remote);
    writeFileSync(params, 'TASKOID_HOST=taskoid.example.test\n');
  });

  describe.each(lifecycleShells)('temporary file lifecycle under %s', (shell) => {
    let tmp: string;

    beforeEach(() => {
      tmp = join(box.root, 'tmp');
      mkdirSync(tmp);
    });

    it.each(lifecycleSignals.flatMap((signal) => [1, 4].map((creation) => [signal, creation] as const)))('cleans up after %s at creation %i', async (signal, creation) => {
      interruptCreation(creation, signal);
      const result = await runInProcessGroup(promote, standard(), { ...gitEnv(), TMPDIR: tmp }, target, shell);
      expect(existsSync(`${box.stdin}.signal`), result.stderr).toBe(true);
      expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
      expect(readdirSync(tmp)).toEqual([]);
      expect(result.status, result.stderr).toBe(1);
      expect(readFileSync(`${box.stdin}.mktemp`, 'utf8')).toBe(`${creation}\n`);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
    });

    it.each(lifecycleSignals)('cleans up despite %s during exit cleanup', async (signal) => {
      stub('cat', 'exit 9');
      interruptCleanup('taskoid-promote', signal);
      const result = await runInProcessGroup(promote, standard(), { ...gitEnv(), TMPDIR: tmp }, target, shell);
      expect(readdirSync(tmp)).toEqual([]);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain(`promote: cannot read the parameter file ${params}`);
      expect(existsSync(`${box.stdin}.signal`), result.stderr).toBe(true);
      expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
      expect(calls().filter((line) => line.startsWith('rm '))).toHaveLength(1);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
    });

    it('cleans up when signalled at the EXIT boundary', async () => {
      signalAtExitBoundary(promote);
      stub('cat', 'exit 9');
      const result = await runInProcessGroup(promote, standard(), { ...gitEnv(), TMPDIR: tmp }, target, shell);
      expect(existsSync(`${box.stdin}.signal`), result.stderr).toBe(true);
      expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
      expect(result.status, result.stderr).toBe(1);
      expect(readdirSync(tmp)).toEqual([]);
    });

    it('cleans up when the last mktemp fails', async () => {
      stub('mktemp', [
        'count=0',
        '[ ! -f "$STUB_STDIN.mktemp" ] || read -r count <"$STUB_STDIN.mktemp"',
        'count=$((count + 1))',
        'printf \'%s\\n\' "$count" >"$STUB_STDIN.mktemp"',
        '[ "$count" -ne 4 ] || exit 9',
        `exec "${realMktemp}" "$@"`,
      ].join('\n'));
      const result = await runInProcessGroup(promote, standard(), { ...gitEnv(), TMPDIR: tmp }, target, shell);
      expect(readdirSync(tmp)).toEqual([]);
      expect(result.status, result.stderr).toBe(9);
      expect(readFileSync(`${box.stdin}.mktemp`, 'utf8')).toBe('4\n');
      expect(existsSync(join(target, 'clusters'))).toBe(false);
    });
  });

  it.each([
    ['baseline', ['--auth-stage', 'baseline']],
    ['own-accounts', ['--auth-stage', 'own-accounts']],
  ])('refuses a source HEAD different from --sha on %s (F-03)', (_label, stageArgs) => {
    const result = promoteWith([...required(), ...stageArgs, '--sha', 'f'.repeat(40)]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('source HEAD must equal --sha');
    expect(existsSync(join(target, 'clusters'))).toBe(false);
  });

  it.each([
    ['baseline', ['--auth-stage', 'baseline']],
    ['own-accounts', ['--auth-stage', 'own-accounts']],
    ['own-accounts --stopped', ['--auth-stage', 'own-accounts', '--stopped']],
  ])('refuses an unverified image digest on %s (F-03)', (_label, stageArgs) => {
    stub('gh', 'exit 1');
    const result = promoteWith([...required(), ...stageArgs]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('attestation');
  });

  it('refuses malformed rendered YAML before signing (F-03)', () => {
    const result = promoteWith(standard(), { STUB_RENDER_EXTRA: 'broken: [\n' });
    expect(result.status).toBe(1);
    expect(existsSync(join(target, 'clusters'))).toBe(false);
  });

  it('keeps YAML-looking subjects as strings (F-03)', () => {
    writeFileSync(params, 'TASKOID_HOST=taskoid.example.test\nOWNER_SUBJECT=123456\n');
    const result = promoteWith(standard(), { STUB_RENDER_EXTRA: '  owner: <OWNER_SUBJECT>\n' });
    expect(result.status, result.stderr).toBe(0);
    expect(rendered('app')).toMatch(/owner: ["']123456["']/);
  });

  it('refuses a dirty production tree that hides a tracked tailnet listener (F-03)', () => {
    expect(promoteWith([...standard(), '--with-tailnet']).status).toBe(0);
    rmSync(join(target, 'clusters/prod-1/taskoid/app/tailnet.yaml'));
    const result = promoteWith(standard());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('production manifests have uncommitted changes');
  });

  it.each([
    ['baseline', ['--auth-stage', 'baseline'], true],
    ['own-accounts', ['--auth-stage', 'own-accounts'], false],
    ['own-accounts --stopped', ['--auth-stage', 'own-accounts', '--stopped'], false],
  ])('refuses implicit removal of an existing tailnet listener on %s (F-03)', (_label, stageArgs, allowWithTailnet) => {
    expect(promoteWith([...standard(), '--with-tailnet']).status).toBe(0);
    const result = promoteWith([...required(), ...stageArgs]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--without-tailnet');
    expect(result.stderr.includes('--with-tailnet')).toBe(allowWithTailnet);
    expect(existsSync(join(target, 'clusters/prod-1/taskoid/app/tailnet.yaml'))).toBe(true);
    const explicit = promoteWith([...required(), ...stageArgs, '--without-tailnet', '--no-push']);
    expect(explicit.status, explicit.stderr).toBe(0);
    expect(existsSync(join(target, 'clusters/prod-1/taskoid/app/tailnet.yaml'))).toBe(false);
  });

  it('renders the four parts, makes one signed commit and pushes it', () => {
    const result = promoteWith(standard());
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(join(target, 'clusters/prod-1/taskoid')).sort()).toEqual(['app', 'data', 'migrate']);
    expect(readdirSync(join(target, 'clusters/prod-1/taskoid/app'))).toEqual(['manifests.yaml']);
    const revisions = new Set<string>();
    for (const part of ['data', 'migrate', 'app']) {
      const manifest = rendered(part);
      expect(manifest).toContain(`name: ${part}\n`);
      expect(manifest).toContain(`image: ghcr.io/coderoadpl/taskoid@${DIGEST}\n`);
      expect(manifest).toContain(`sha: ${RELEASE_SHA}\n`);
      expect(manifest).toContain('host: taskoid.example.test\n');
      expect(manifest).not.toMatch(/<[A-Z0-9_]+>/);
      revisions.add(/config-revision: ([0-9a-f]{16})\n/.exec(manifest)?.[1] ?? 'missing');
    }
    expect([...revisions]).toHaveLength(1);
    expect(revisions.has('missing')).toBe(false);
    const head = git(target, 'rev-parse', 'HEAD');
    expect(git(target, 'cat-file', 'commit', 'HEAD')).toContain('gpgsig -----BEGIN PGP SIGNATURE-----');
    const message = git(target, 'log', '-1', '--format=%B');
    expect(message).toContain(`Promote taskoid ${RELEASE_SHA}`);
    expect(message).toContain(`Image digest: ${DIGEST}`);
    expect(message).toContain(`Config revision: ${[...revisions][0] ?? ''}`);
    expect(message).toContain('Auth stage: baseline');
    expect(message).toContain(`Manifests from: ${git(source, 'rev-parse', 'HEAD')}`);
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(head);
    expect(calls()).toContain(`gh attestation verify oci://ghcr.io/coderoadpl/taskoid@${DIGEST} --repo coderoadpl/taskoid --signer-workflow coderoadpl/taskoid/.github/workflows/release-image.yml --source-digest ${RELEASE_SHA}`);
    expect(kustomized()).toEqual(['data', 'migrate', 'app']);
    expect(readdirSync(box.root).filter((name) => name.startsWith('taskoid-promote.'))).toEqual([]);

    expect(result.stdout).toContain(`pushed ${head}`);

    rejectPushes();
    const again = promoteWith(standard());
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain(`commit ${head} already holds ${DIGEST}, nothing to commit or push`);
    expect(git(target, 'rev-parse', 'HEAD')).toBe(head);
  });

  it.each([['an empty repository', false], ['a repository with a history', true]])('pushes the pending promotion that a failed push left local, into %s', (_name, history) => {
    if (history) {
      commitFile('clusters/prod-1/other/app.yaml');
      git(target, 'push', '--quiet', 'origin', 'main');
    }
    rejectPushes();
    const failed = promoteWith(standard());
    expect(failed.status).toBe(1);
    const head = git(target, 'rev-parse', 'HEAD');
    expect(failed.stderr).toContain(`the push of ${head} is not confirmed`);

    acceptPushes();
    const retried = promoteWith(standard());
    expect(retried.status, retried.stderr).toBe(0);
    expect(retried.stdout).toContain(`pushed ${head}`);
    expect(git(target, 'rev-parse', 'HEAD')).toBe(head);
    expect(remoteMain()).toBe(head);
  });

  it('does not call an accepted push unpushed when the connection breaks after it', () => {
    const receivePack = join(box.bin, 'receive-pack');
    writeFileSync(receivePack, '#!/bin/sh\ngit-receive-pack "$@"\nexit 1\n');
    chmodSync(receivePack, 0o755);
    git(target, 'config', 'remote.origin.receivepack', receivePack);
    const broken = promoteWith(standard());
    const head = git(target, 'rev-parse', 'HEAD');
    expect(broken.status).toBe(1);
    expect(remoteMain()).toBe(head);
    expect(broken.stderr).toContain(`the push of ${head} is not confirmed; the remote may have accepted it`);
    expect(broken.stderr).not.toContain('is not pushed');

    const again = promoteWith(standard());
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain(`commit ${head} already holds ${DIGEST}, nothing to commit or push`);
  });

  it('pushes the commit it checked, even when HEAD moves during the check', () => {
    expect(promoteWith([...standard(), '--no-push']).status).toBe(0);
    const head = git(target, 'rev-parse', 'HEAD');
    stub('signer', 'cat >/dev/null\ngit update-ref HEAD "$(git commit-tree -m other -p HEAD "HEAD^{tree}")"\nprintf \'\\n[GNUPG:] GOODSIG TESTKEY Promoter\\n\'');
    const result = promoteWith(standard());
    expect(result.status, result.stderr).toBe(0);
    expect(git(target, 'rev-parse', 'HEAD')).not.toBe(head);
    expect(remoteMain()).toBe(head);
  });

  describe('with a published promotion', () => {
    let published: string;

    beforeEach(() => {
      expect(promoteWith(standard()).status).toBe(0);
      published = remoteMain();
    });

    const refuse = (args: string[], message: string, extra: Record<string, string> = {}): void => {
      const head = git(target, 'rev-parse', 'HEAD');
      const result = promoteWith(args, extra);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stderr).toContain('use a fresh clone of main');
      expect(git(target, 'rev-parse', 'HEAD')).toBe(head);
      expect(git(target, 'status', '--porcelain')).toBe('');
      expect(remoteMain()).toBe(published);
    };
    const NOT_LEVEL = 'neither level with origin nor exactly one pending promotion ahead';

    it('refuses to publish an unrelated commit that is ahead', () => {
      commitFile('clusters/prod-1/other/app.yaml');
      refuse(standard(), NOT_LEVEL);
    });

    it.each([['unsigned', '--no-gpg-sign'], ['signed', '--gpg-sign']])('refuses an unrelated empty commit that is %s', (_name, sign) => {
      git(target, 'commit', '--quiet', sign, '--allow-empty', '--message', 'unrelated');
      refuse(standard(), NOT_LEVEL);
    });

    it('refuses a pending promotion whose signature is missing or does not verify', () => {
      expect(promoteWith([...standard(), '--with-tailnet', '--no-push']).status).toBe(0);
      const message = 'cannot be verified here';
      refuse([...standard(), '--with-tailnet'], message, { STUB_VERIFY_STATUS: '1' });
      git(target, 'commit', '--quiet', '--amend', '--no-edit', '--no-gpg-sign');
      refuse([...standard(), '--with-tailnet'], message);
    });

    it('refuses a commit in its own directory that is not this promotion', () => {
      commitFile('clusters/prod-1/taskoid/extra/app.yaml');
      refuse(standard(), 'is not this promotion');
    });

    it('refuses a pending promotion with other settings', () => {
      expect(promoteWith([...standard(), '--with-tailnet', '--no-push']).status).toBe(0);
      writeFileSync(params, 'TASKOID_HOST=other.example.test\n');
      refuse([...standard(), '--with-tailnet'], 'is not this promotion');
    });

    it('refuses two local commits, even when the last one is a promotion', () => {
      commitFile('clusters/prod-1/other/app.yaml');
      expect(promoteWith([...standard(), '--with-tailnet', '--no-push']).status).toBe(0);
      refuse([...standard(), '--with-tailnet'], NOT_LEVEL);
    });

    it('refuses a clone that is behind or has diverged', () => {
      const other = join(box.root, 'other');
      git(box.root, 'clone', '--quiet', remote, other);
      git(other, 'commit', '--quiet', '--no-gpg-sign', '--allow-empty', '--message', 'newer');
      git(other, 'push', '--quiet', 'origin', 'main');
      published = remoteMain();
      refuse(standard(), NOT_LEVEL);
      expect(promoteWith([...standard(), '--with-tailnet', '--no-push']).status).toBe(0);
      refuse([...standard(), '--with-tailnet'], NOT_LEVEL);
    });

    it.each([['another branch', ['checkout', '--quiet', '-b', 'side']], ['a detached commit', ['checkout', '--quiet', '--detach']]])('refuses %s', (_name, checkout) => {
      git(target, ...checkout);
      refuse(standard(), 'the production clone is not on main');
    });
  });

  it('writes nothing when main of the production repository cannot be read', () => {
    git(target, 'remote', 'set-url', 'origin', join(box.root, 'unreachable.git'));
    const result = promoteWith(standard());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cannot read main of the production repository');
    expect(existsSync(join(target, 'clusters'))).toBe(false);
  });

  it('adds the tailnet manifests on request and keeps the commit local with --no-push', () => {
    const result = promoteWith([...standard(), '--with-tailnet', '--no-push']);
    expect(result.status, result.stderr).toBe(0);
    expect(rendered('app', 'tailnet.yaml')).toContain('name: tailnet\n');
    expect(result.stdout).toContain('not pushed');
    expect(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/main'], { cwd: remote, env: env(gitEnv()) }).status).not.toBe(0);
  });

  it('renders the app and migrate parts from the cutover overlays and rolls back to the baseline in one commit each', () => {
    writeFileSync(params, 'TASKOID_HOST=taskoid.example.test\nOWNER_SUBJECT=248289761001\n');
    const cutover = promoteWith([...required(), '--auth-stage', 'cutover', '--no-push']);
    expect(cutover.status, cutover.stderr).toBe(0);
    expect(kustomized()).toEqual(['data', 'migrate-cutover', 'app-cutover']);
    expect(readdirSync(join(target, 'clusters/prod-1/taskoid')).sort()).toEqual(['app', 'data', 'migrate']);
    expect(rendered('app')).toContain('name: app-cutover\n');
    expect(rendered('migrate')).toContain('name: migrate-cutover\n');
    expect(git(target, 'log', '-1', '--format=%B')).toContain('Auth stage: cutover');
    expect(cutover.stdout).toContain('auth stage cutover');
    const cutoverHead = git(target, 'rev-parse', 'HEAD');

    const rollback = promoteWith([...standard(), '--no-push']);
    expect(rollback.status, rollback.stderr).toBe(0);
    expect(rendered('app')).toContain('name: app\n');
    expect(rendered('app')).not.toContain('app-cutover');
    expect(rendered('migrate')).toContain('name: migrate\n');
    expect(git(target, 'rev-parse', 'HEAD~1')).toBe(cutoverHead);
    expect(git(target, 'log', '-1', '--format=%B')).toContain('Auth stage: baseline');
    expect(git(target, 'diff', '--name-only', 'HEAD~1', 'HEAD').split('\n')).toContain('clusters/prod-1/taskoid/app/manifests.yaml');
    expect(git(target, 'diff', '--name-only', 'HEAD~1', 'HEAD').split('\n').filter((file) => !file.startsWith('clusters/prod-1/taskoid/'))).toEqual([]);
  });

  it('renders the own-accounts stage without an owner subject and stops it in place', () => {
    const serving = promoteWith([...required(), '--auth-stage', 'own-accounts', '--no-push']);
    expect(serving.status, serving.stderr).toBe(0);
    expect(kustomized()).toEqual(['data', 'migrate-own-accounts', 'app-own-accounts']);
    expect(git(target, 'log', '-1', '--format=%B')).toMatch(/^Auth stage: own-accounts$/m);
    const stopped = promoteWith([...required(), '--auth-stage', 'own-accounts', '--stopped', '--no-push']);
    expect(stopped.status, stopped.stderr).toBe(0);
    expect(rendered('app')).toContain('name: app-own-accounts-stopped\n');
    expect(rendered('migrate')).toContain('name: migrate-own-accounts\n');
    expect(git(target, 'log', '-1', '--format=%B')).toMatch(/^Auth stage: own-accounts \(stopped\)$/m);
  });

  it.each([
    ['no auth stage', [], 2, 'Usage: promote.sh'],
    ['an unknown auth stage', ['--auth-stage', 'tailnet-only'], 1, '--auth-stage must be baseline, cutover or own-accounts'],
    ['own accounts with a tailnet listener', ['--auth-stage', 'own-accounts', '--with-tailnet'], 1, 'has no tailnet listener'],
    ['a stopped cutover', ['--auth-stage', 'cutover', '--stopped'], 1, '--stopped is for --auth-stage own-accounts only'],
    ['both tailnet flags', ['--auth-stage', 'baseline', '--with-tailnet', '--without-tailnet'], 1, 'choose only one tailnet flag'],
    ['an auth stage without a value', ['--auth-stage'], 2, 'Usage: promote.sh'],
  ])('refuses %s', (_name, stage, status, message) => {
    const result = promoteWith([...required(), ...stage]);
    expect(result.status).toBe(status);
    expect(result.stderr).toContain(message);
    expect(existsSync(join(target, 'clusters'))).toBe(false);
    expect(calls()).toEqual([]);
  });

  it.each<readonly [string, string, string]>([
    ['a missing OWNER_SUBJECT', 'TASKOID_HOST=taskoid.example.test\n', 'needs OWNER_SUBJECT in the parameter file'],
    ['an empty OWNER_SUBJECT', 'TASKOID_HOST=taskoid.example.test\nOWNER_SUBJECT=\n', 'the value of OWNER_SUBJECT is empty'],
    ...['example-owner-subject', 'OWNER-PLACEHOLDER', 'subject-pending', 'TODO', 'tbd', 'changeme', 'unknown'].map(
      (subject) => [`the placeholder subject ${subject}`, `TASKOID_HOST=taskoid.example.test\nOWNER_SUBJECT=${subject}\n`, 'OWNER_SUBJECT looks like a placeholder'] as const,
    ),
  ])('refuses a cutover with %s before rendering anything', (_name, parameterFile, message) => {
    writeFileSync(params, parameterFile);
    const result = promoteWith([...required(), '--auth-stage', 'cutover']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(existsSync(join(target, 'clusters'))).toBe(false);
    expect(calls()).toEqual([]);
  });

  it.each(['baseline', 'cutover'])('refuses a duplicate OWNER_SUBJECT on the %s stage before rendering anything', (stage) => {
    writeFileSync(params, 'TASKOID_HOST=taskoid.example.test\nOWNER_SUBJECT=example-owner-subject\nOWNER_SUBJECT=together:owner-42\n');
    const result = promoteWith([...required(), '--auth-stage', stage]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('OWNER_SUBJECT is set more than once in the parameter file (again on line 3)');
    expect(existsSync(join(target, 'clusters'))).toBe(false);
    expect(calls()).toEqual([]);
  });

  it('promotes the baseline while the owner subject is still a placeholder', () => {
    writeFileSync(params, 'TASKOID_HOST=taskoid.example.test\nOWNER_SUBJECT=example-owner-subject\n');
    const result = promoteWith([...standard(), '--no-push']);
    expect(result.status, result.stderr).toBe(0);
    expect(kustomized()).toEqual(['data', 'migrate', 'app']);
  });

  it('replaces a part instead of leaving stale files behind', () => {
    expect(promoteWith([...standard(), '--with-tailnet', '--no-push']).status).toBe(0);
    expect(promoteWith([...standard(), '--without-tailnet', '--no-push']).status).toBe(0);
    expect(readdirSync(join(target, 'clusters/prod-1/taskoid/app'))).toEqual(['manifests.yaml']);
    expect(git(target, 'status', '--porcelain')).toBe('');
  });

  it.each([
    ['a missing argument', ['--digest', DIGEST], {}, '', 2, 'Usage: promote.sh'],
    ['a short digest', ['--digest', 'sha256:abc', '--sha', RELEASE_SHA], {}, '', 1, '--digest must look like'],
    ['a tag instead of a digest', ['--digest', 'v1.2.3', '--sha', RELEASE_SHA], {}, '', 1, '--digest must look like'],
    ['an abbreviated commit id', ['--digest', DIGEST, '--sha', 'abc1234'], {}, '', 1, '--sha must be a full'],
    ['a computed key in the parameter file', ['--digest', DIGEST, '--sha', RELEASE_SHA], {}, 'APP_DIGEST=abc\n', 1, 'APP_DIGEST is set by promote.sh'],
    ['a value that could break out of the substitution', ['--digest', DIGEST, '--sha', RELEASE_SHA], {}, 'TASKOID_HOST=a|b\n', 1, 'holds a character outside'],
    ['a line that is not KEY=value', ['--digest', DIGEST, '--sha', RELEASE_SHA], {}, 'TASKOID_HOST\n', 1, 'is not KEY=value'],
    ['a placeholder the parameter file leaves unset', ['--digest', DIGEST, '--sha', RELEASE_SHA], {}, 'OTHER=x\n', 1, 'leaves these placeholders unset: <TASKOID_HOST>'],
    ['a rendered Secret object', ['--digest', DIGEST, '--sha', RELEASE_SHA], { STUB_RENDER_EXTRA: '---\napiVersion: v1\nkind: Secret\nmetadata:\n  name: leaked\n' }, 'TASKOID_HOST=taskoid.example.test\n', 1, 'holds a Secret object'],
    ['a render that fails', ['--digest', DIGEST, '--sha', RELEASE_SHA], { STUB_RENDER_FAIL: '1' }, 'TASKOID_HOST=taskoid.example.test\n', 1, 'cannot render overlays/prod-1/data'],
  ])('refuses %s', (_name, args, extra, parameterFile, status, message) => {
    writeFileSync(params, parameterFile);
    const result = promoteWith(args.length > 2 ? [...args, '--params', params, '--auth-stage', 'baseline'] : args, extra);
    expect(result.status).toBe(status);
    expect(result.stderr).toContain(message);
    expect(existsSync(join(target, 'clusters'))).toBe(false);
    expect(readdirSync(box.root).filter((name) => name.startsWith('taskoid-promote.'))).toEqual([]);
  });

  describe.each(['sh', ...(which('dash') === '' ? [] : ['dash'])])('KUBE_API_ADDRESS under %s', (shell) => {
    it.each([
      '2001:db8::',
      '192.0.2.0/24',
      '0.0.0.0/0',
      '0.0.0.0',
      '192.0.2.10,192.0.2.11',
      'api.example.test',
      '192.0.2.10:6443',
      '999.0.0.1',
      '192.0.2',
      '192.0.2.10.1',
      '192.0.02.10',
    ])('refuses %s before rendering, committing or pushing', (address) => {
      writeFileSync(params, `TASKOID_HOST=taskoid.example.test\nKUBE_API_ADDRESS=${address}\n`);
      stub('git', `exec "${which('git')}" "$@"`);
      const result = promoteWith(standard(), {}, target, shell);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('KUBE_API_ADDRESS must be one canonical IPv4 address other than 0.0.0.0');
      expect(result.stderr).toContain('ops/k8s/README.md §6');
      expect(calls()).toEqual([]);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each([
      ['inside the address', 'TASKOID_HOST=taskoid.example.test\nKUBE_API_ADDRESS=192.0.2.1\u00002\n', '192.0.2.1\u00002', 'params.env'],
      ['in another key', 'TASKOID_HOST=taskoid.\u0000example.test\nKUBE_API_ADDRESS=192.0.2.11\n', 'taskoid.\u0000example.test', 'params.env'],
      ['on the last line without a newline', 'TASKOID_HOST=taskoid.example.test\nKUBE_API_ADDRESS=192.0.2.1\u00002', '192.0.2.1\u00002', 'params.env'],
      ['in a file named -', 'TASKOID_HOST=taskoid.\u0000example.test\n', 'taskoid.\u0000example.test', '-'],
    ])('refuses a NUL byte %s before rendering, committing or pushing', (_name, parameterFile, value, name) => {
      writeFileSync(join(target, name), parameterFile);
      params = name === '-' ? name : join(target, name);
      stub('git', `exec "${which('git')}" "$@"`);
      const result = promoteWith(standard(), {}, target, shell);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('the parameter file contains a NUL byte or cannot be checked');
      expect(`${result.stdout}${result.stderr}`).not.toContain(value);
      expect(`${result.stdout}${result.stderr}`).not.toContain(value.replaceAll('\u0000', ''));
      expect(calls()).toEqual([]);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(readdirSync(box.root).filter((name) => name.startsWith('taskoid-promote.'))).toEqual([]);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each([
      ['a clean file', 'TASKOID_HOST=taskoid.example.test\n', 'cat\nexit 9'],
      ['a NUL file', 'TASKOID_HOST=taskoid.\u0000example.test\n', 'cat\nexit 9'],
      ['a NUL file with partial tr output', 'KUBE_API_ADDRESS=192.0.2.1\u00001\nTASKOID_HOST=taskoid.example.tax', `if [ "$1" = -d ]; then /bin/dd bs=1 count=60 2>/dev/null; exit 9; fi; exec "${which('tr')}" "$@"`],
    ])('refuses %s when tr fails before rendering, committing or pushing', (_name, parameterFile, tr) => {
      writeFileSync(params, parameterFile);
      stub('git', `exec "${which('git')}" "$@"`);
      stub('tr', tr);
      const result = promoteWith(standard(), {}, target, shell);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('promote: the parameter file contains a NUL byte or cannot be checked');
      expect(calls()).toEqual(['tr -d \\000']);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each(['-', '-foo'])('promotes with the parameter file named %s passed by exactly that name', (name) => {
      writeFileSync(join(target, name), 'TASKOID_HOST=taskoid.example.test\n');
      params = name;
      const result = promoteWith(standard(), {}, target, shell);
      expect(result.status, result.stderr).toBe(0);
      expect(rendered('app')).toContain('host: taskoid.example.test\n');
      expect(remoteMain()).toBe(git(target, 'rev-parse', 'HEAD'));
      expect(result.stdout).toContain('pushed');
    });

    it.each(['directory', 'pipe'])('refuses a parameter %s before rendering, committing or pushing', (kind) => {
      rmSync(params);
      if (kind === 'directory') mkdirSync(params);
      else expect(spawnSync('mkfifo', [params]).status).toBe(0);
      stub('git', `exec "${which('git')}" "$@"`);
      const result = promoteWith(standard(), {}, target, shell);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`promote: cannot read the parameter file ${params}; it must be a regular file`);
      expect(calls()).toEqual([]);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each(['/dev/stdin', '/dev/./stdin', '//dev/fd/0', 'stdin-link'])('refuses a single NUL byte through %s before rendering, committing or pushing', (name) => {
      writeFileSync(params, '\u0000');
      const input = openSync(params, 'r');
      const tmp = join(box.root, 'tmp');
      mkdirSync(tmp);
      if (name === 'stdin-link') {
        params = join(target, name);
        symlinkSync('/dev/stdin', params);
      } else params = name;
      stub('git', `exec "${which('git')}" "$@"`);
      try {
        const result = spawnSync(shell, [promote, ...standard()], {
          encoding: 'utf8', env: env({ ...gitEnv(), TMPDIR: tmp }), cwd: target, timeout: 20_000, stdio: [input, 'pipe', 'pipe'],
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('promote: the parameter file contains a NUL byte or cannot be checked');
        expect(calls()).toEqual([]);
        expect(existsSync(join(target, 'clusters'))).toBe(false);
        expect(readdirSync(tmp)).toEqual([]);
        expect(git(target, 'rev-list', '--all')).toBe('');
        expect(git(remote, 'rev-list', '--all')).toBe('');
      } finally {
        closeSync(input);
      }
    });

    it.each(['path', '/dev/stdin'])('promotes a clean regular parameter file through %s without leaving a private copy', (name) => {
      const input = openSync(params, 'r');
      const tmp = join(box.root, 'tmp');
      mkdirSync(tmp);
      if (name === '/dev/stdin') params = name;
      try {
        const result = spawnSync(shell, [promote, ...standard()], {
          encoding: 'utf8', env: env({ ...gitEnv(), TMPDIR: tmp }), cwd: target, timeout: 20_000, stdio: [input, 'pipe', 'pipe'],
        });
        expect(result.status, result.stderr).toBe(0);
        expect(rendered('app')).toContain('host: taskoid.example.test\n');
        expect(kustomized()).toEqual(['data', 'migrate', 'app']);
        expect(remoteMain()).toBe(git(target, 'rev-parse', 'HEAD'));
        expect(result.stdout).toContain('pushed');
        expect(readdirSync(tmp)).toEqual([]);
      } finally {
        closeSync(input);
      }
    });

    it('refuses partial cat output before rendering, committing or pushing', () => {
      const tmp = join(box.root, 'tmp');
      mkdirSync(tmp);
      stub('git', `exec "${which('git')}" "$@"`);
      stub('cat', '/bin/dd bs=1 count=12 2>/dev/null\nexit 9');
      const result = promoteWith(standard(), { TMPDIR: tmp }, target, shell);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`promote: cannot read the parameter file ${params}`);
      expect(calls()).toEqual(['cat ']);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(readdirSync(tmp)).toEqual([]);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each([['KUBE_API_ADDRESS', '192.0.2.10'], ['DATABASE_ADDRESS', '192.0.2.20']])('refuses the example %s before rendering, committing or pushing', (key, example) => {
      writeFileSync(params, `TASKOID_HOST=taskoid.example.test\n${key}=${example}\n`);
      stub('git', `exec "${which('git')}" "$@"`);
      const result = promoteWith(standard(), {}, target, shell);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${key} still holds the params.example.env value`);
      expect(result.stderr).toContain('ops/k8s/README.md §6');
      expect(`${result.stdout}${result.stderr}`).not.toContain(example);
      expect(calls()).toEqual([]);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each([
      ['DATABASE_PORT', 'postgres'], ['DATABASE_PORT', '0'], ['DATABASE_PORT', '65536'], ['DATABASE_PORT', '99999999999999999999'],
      ['DATABASE_HOST', 'db.example.test'], ['DATABASE_HOST', 'Db'], ['DATABASE_HOST', 'db-'], ['DATABASE_CA_BASE64', 'QQ=='],
      ['DATABASE_CA_BASE64', 'MIIBijCCATGgAwIBAgIUXPonCRvM4uUNZ/KCWuLY/LT+gDwwCgYIKoZIzj0EAwIwGzEZMBcGA1UEAwwQZXhhbXBsZS1kYXRhYmFzZTAeFw0yNjEyMjYxODUyNDRaFw0zNjEyMjMxODUyNDRaMBsxGTAXBgNVBAMMEGV4YW1wbGUtZGF0YWJhc2UwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAATCA76ak5rRK+GGTtmwA1bB4c+eu1dE/kJh62m52ueab4Y+WdSGdKlXLOKDbAohRYdnMDeRHK9nxybOm4MyP4tbo1MwUTAdBgNVHQ4EFgQUFnkAPrVfyCbQb1+kz0s4tNFkTYkwHwYDVR0jBBgwFoAUFnkAPrVfyCbQb1+kz0s4tNFkTYkwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiA154HNX7zk9ERiZvutK6/PH+/CxN6OabkeLzCRkwEmFwIgOG90owj8PNn/s5gQYZBV4fNkcoYgKxyL0OSlgiA0+cY='],
      ['DATABASE_CA_BASE64', Buffer.from('-----BEGIN CERTIFICATE-----\nQQ==\n-----END CERTIFICATE-----\n').toString('base64')],
    ])('refuses %s=%s before rendering anything', (key, value) => {
      writeFileSync(params, `TASKOID_HOST=taskoid.example.test\n${key}=${value}\n`);
      stub('git', `exec "${which('git')}" "$@"`);
      const result = promoteWith(standard(), {}, target, shell);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${key} must be`);
      expect(calls()).toEqual([]);
    });

    describe('DATABASE_CA_BASE64 bundle guards', () => {
      const VALID_CA_PEM = '-----BEGIN CERTIFICATE-----\nMIIBWTCCAQCgAwIBAgIUDrFbDdBT5kyFKK4iE5kPZ0xFCQ0wCgYIKoZIzj0EAwIw\nEzERMA8GA1UEAwwIdmFsaWQtY2EwHhcNMjYxMjI4MjIzNDAzWhcNMzYxMjI1MjIz\nNDAzWjATMREwDwYDVQQDDAh2YWxpZC1jYTBZMBMGByqGSM49AgEGCCqGSM49AwEH\nA0IABNmxHuduIY0N3YAeqc0F0lv3cEaH1u5yhItllqoFM1Zj15FUmnf/bciKQtzz\n+iTm/PZO/KcgZ/yrxHG48rxBnxujMjAwMB0GA1UdDgQWBBRuW5PTBcgnX40Ko2gH\nL618Vd1KdDAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCIBfdnSnz\nFbJ3GXLbXAhly5YGc2bzcGL60FtF0iomXeuxAiAnffihRIjduo7byJpNCSgPwS62\nRkzvwW8IrH3FeLrKmA==\n-----END CERTIFICATE-----\n';
      const VALID_CA_2_PEM = '-----BEGIN CERTIFICATE-----\nMIIBbzCCARSgAwIBAgIUf/hBjeJBoNUbQXV7ApzuzRXSqZwwCgYIKoZIzj0EAwIw\nFTETMBEGA1UEAwwKdmFsaWQtY2EtMjAeFw0yNjEyMjgyMjM0MDNaFw0zNjEyMjUy\nMjM0MDNaMBUxEzARBgNVBAMMCnZhbGlkLWNhLTIwWTATBgcqhkjOPQIBBggqhkjO\nPQMBBwNCAATqjQu+4sCSVmvl0YRy1kiVN3O1oYsCJBnZiZBpF69oTzjN558L4hEA\nmH4aIwMmMPdsYjNRWueh/0Cba6qogAdIo0IwQDAdBgNVHQ4EFgQUxhXQ+zxYxGTu\nAGmUgtMGJR1pwNYwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAQYwCgYI\nKoZIzj0EAwIDSQAwRgIhAPEe4TyhIzw7evU11B8HFi2f6MU130Nnwk2Eh4RKsb7M\nAiEAsrrATb8Lyhwhe6FliWBOJsGoOzOOh6CmSEg1s5WD8pw=\n-----END CERTIFICATE-----\n';
      const EXPIRED_CA_PEM = '-----BEGIN CERTIFICATE-----\nMIIBXzCCAQSgAwIBAgIUCDgzLoSUG4h8vr/h0o53iyO75JowCgYIKoZIzj0EAwIw\nFTETMBEGA1UEAwwKZXhwaXJlZC1jYTAeFw0yMDAxMDEwMDAwMDBaFw0yMDAxMDIw\nMDAwMDBaMBUxEzARBgNVBAMMCmV4cGlyZWQtY2EwWTATBgcqhkjOPQIBBggqhkjO\nPQMBBwNCAAT5R2kI21IwnEJ4ffYRuX3q4meZlY46juPcPOvrT5WPgEwy9YpBCcXu\nSCrRqT7VqpLL2QXmWDoC1BAP4skwqPVGozIwMDAdBgNVHQ4EFgQUJVYtYz4eT2Qm\nux3ThxE6zyCt9powDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEA\nra3Akw0AbS8M46vi8DvlO4bYMNuqEzcWu72kyArpM04CIQDaoLHm6yrAm2r0WfF9\n4oKQDEJ/rVoVRmNYUwOOwuK1BQ==\n-----END CERTIFICATE-----\n';
      const LEAF_CA_FALSE_PEM = '-----BEGIN CERTIFICATE-----\nMIIBYDCCAQegAwIBAgIUME09rg89ogWAUvNlsR6j7vCP0hYwCgYIKoZIzj0EAwIw\nGDEWMBQGA1UEAwwNbGVhZi1jYS1mYWxzZTAeFw0yNjEyMjgyMjM0MDNaFw0zNjEy\nMjUyMjM0MDNaMBgxFjAUBgNVBAMMDWxlYWYtY2EtZmFsc2UwWTATBgcqhkjOPQIB\nBggqhkjOPQMBBwNCAAQYwYNZMUHO2cvTjgx5kT0rTS0SxWRHiCi58Apsp/JeyW0+\n++ZU36mCL0k5V5/9By9KXeXaqq9IlAzunO259b3Voy8wLTAdBgNVHQ4EFgQUUhVX\nsAqcAhCkAN8JwgjqVYj+FKMwDAYDVR0TAQH/BAIwADAKBggqhkjOPQQDAgNHADBE\nAiAw+BuGcf3tjmnDXglb1bGzQcnyQBnJe87+pGdWKpKnWAIgTvryOFA53cn0lTxM\nxH/o9o2z9DA1ODl3gHpeOfaZirg=\n-----END CERTIFICATE-----\n';
      const LEAF_NO_BC_PEM = '-----BEGIN CERTIFICATE-----\nMIIBKDCB0KADAgECAhRIT8AtKoD2QN1mlwyUrcHwFmRVxTAKBggqhkjOPQQDAjAV\nMRMwEQYDVQQDDApsZWFmLW5vLWJjMB4XDTI2MTIyODIyMzQwM1oXDTM2MTIyNTIy\nMzQwM1owFTETMBEGA1UEAwwKbGVhZi1uby1iYzBZMBMGByqGSM49AgEGCCqGSM49\nAwEHA0IABL+r9HNAJToWF+SkgDz7IIIXDbde9RM+8mpVX6S29aWLukZRALJm08sN\n5w3rQRoLhdtHDhaQdpi5TcmiHDHBVKowCgYIKoZIzj0EAwIDRwAwRAIgDpjhWANO\n3F+qMCaBH7b1XJ5eChwk9wveO0q7yOoaSfcCIDs7zRlF18zyRHIJCksHcEHJFQle\nc2rE7kBN47iebL9z\n-----END CERTIFICATE-----\n';
      const CA_NO_CERTSIGN_PEM = '-----BEGIN CERTIFICATE-----\nMIIBdjCCARygAwIBAgIUC72DHFteRt7ZnumoTFfR1pLQm4AwCgYIKoZIzj0EAwIw\nGTEXMBUGA1UEAwwOY2Etbm8tY2VydHNpZ24wHhcNMjYxMjI4MjIzNDAzWhcNMzYx\nMjI1MjIzNDAzWjAZMRcwFQYDVQQDDA5jYS1uby1jZXJ0c2lnbjBZMBMGByqGSM49\nAgEGCCqGSM49AwEHA0IABL+9rA3f/Q7CxAr77bv7rAQ53mA7/SstLtBRT7ttZh9B\n+sz1GX7EaknImrcYJPQH8tLMZlGHBNTXi4KblOiNDH6jQjBAMB0GA1UdDgQWBBTy\nTtoM+0+EP6IEeaG7v8xmM1UnGzAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQE\nAwIHgDAKBggqhkjOPQQDAgNIADBFAiEAteaiqUNYJgK7xUfmK9aGnTyiNN0lueQG\n+xG7muu7/aACIF5xCmiLomrq4DZOzPCbyVui2aI6+vlPVD4Nzgk3jT5p\n-----END CERTIFICATE-----\n';

      it.each([
        ['an expired CA certificate', EXPIRED_CA_PEM],
        ['a non-CA leaf certificate with CA:FALSE', LEAF_CA_FALSE_PEM],
        ['a non-CA leaf certificate without Basic Constraints', LEAF_NO_BC_PEM],
        ['a CA certificate whose Key Usage omits keyCertSign', CA_NO_CERTSIGN_PEM],
        ['a bundle whose second certificate is expired', `${VALID_CA_PEM}${EXPIRED_CA_PEM}`],
        ['a bundle whose second certificate is not a CA', `${VALID_CA_PEM}${LEAF_CA_FALSE_PEM}`],
        ['a bundle whose second certificate is malformed', `${VALID_CA_PEM}-----BEGIN CERTIFICATE-----\nQQ==\n-----END CERTIFICATE-----\n`],
        ['a truncated bundle without a closing marker', `${VALID_CA_PEM}-----BEGIN CERTIFICATE-----\nMIIBWTCCAQCg\n`],
        ['non-empty text with zero certificates', '# comment with no certificate block\n'],
        ['a second certificate with an X509 CERTIFICATE header', `${VALID_CA_PEM}${EXPIRED_CA_PEM.replace('BEGIN CERTIFICATE', 'BEGIN X509 CERTIFICATE').replace('END CERTIFICATE', 'END X509 CERTIFICATE')}`],
        ['a second certificate with a TRUSTED CERTIFICATE header', `${VALID_CA_PEM}${EXPIRED_CA_PEM.replace('BEGIN CERTIFICATE', 'BEGIN TRUSTED CERTIFICATE').replace('END CERTIFICATE', 'END TRUSTED CERTIFICATE')}`],
        ['a second expired certificate with trailing tabs on its markers', `${VALID_CA_PEM}${EXPIRED_CA_PEM.replace('-----BEGIN CERTIFICATE-----', '-----BEGIN CERTIFICATE-----\t').replace('-----END CERTIFICATE-----', '-----END CERTIFICATE-----\t')}`],
      ])('refuses %s before rendering anything', (_name, pem) => {
        writeFileSync(params, `TASKOID_HOST=taskoid.example.test\nDATABASE_CA_BASE64=${base64(pem)}\n`);
        stub('git', `exec "${which('git')}" "$@"`);
        const result = promoteWith(standard(), {}, target, shell);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('DATABASE_CA_BASE64 must be');
        expect(calls()).toEqual([]);
        expect(existsSync(join(target, 'clusters'))).toBe(false);
      });

      it.each([
        ['a single valid CA certificate', VALID_CA_PEM],
        ['a bundle of two valid CA certificates', `${VALID_CA_PEM}\n${VALID_CA_2_PEM}`],
        ['a bundle with comments, openssl text, BOM and trailing spaces or tabs', `\uFEFF# Issuer: example\nCertificate:\n    Subject: CN=valid-ca\n${VALID_CA_PEM.replace('-----BEGIN CERTIFICATE-----', '-----BEGIN CERTIFICATE----- \t ').replace('-----END CERTIFICATE-----', '-----END CERTIFICATE-----\t ')}\n# second cert\n${VALID_CA_2_PEM}`],
      ])('accepts %s', (_name, pem) => {
        writeFileSync(params, `TASKOID_HOST=taskoid.example.test\nDATABASE_CA_BASE64=${base64(pem)}\n`);
        const result = promoteWith([...standard(), '--no-push'], {}, target, shell);
        expect(result.status, result.stderr).toBe(0);
      });
    });

    it.each(['\n', ''])('promotes one canonical IPv4 address as a /32 with final newline %j', (newline) => {
      writeFileSync(params, `TASKOID_HOST=taskoid.example.test\nKUBE_API_ADDRESS=192.0.2.11${newline}`);
      const result = promoteWith(standard(), { STUB_RENDER_EXTRA: '  kube-api: <KUBE_API_ADDRESS>/32\n' }, target, shell);
      expect(result.status, result.stderr).toBe(0);
      expect(rendered('app')).toContain('kube-api: 192.0.2.11/32\n');
      expect(remoteMain()).toBe(git(target, 'rev-parse', 'HEAD'));
      expect(result.stdout).toContain('pushed');
    });
  });

  it.each(bashShells)('validates parameters without mutating shell locale variables in subshells under %s (#197)', (bashShell) => {
    stub('tr', `printf 'tr-lc-all=%s\\n' "\${LC_ALL:-}" >>"$STUB_LOG"\nexec "${realTr}" "$@"`);
    const traced = spawnSync(bashShell, ['-x', promote, ...standard(), '--no-push'], {
      encoding: 'utf8', env: env({ ...gitEnv(), PS4: '+SUB=${BASH_SUBSHELL}:' }), cwd: target, timeout: 20_000,
    });
    expect(traced.status, traced.stderr).toBe(0);
    expect(traced.stderr).not.toMatch(SUBSHELL_LOCALE_ASSIGNMENT);
    expect(calls()).toContain('tr-lc-all=C');

    writeFileSync(params, 'TASKOID_HOST=taskoid.\u0000example.test\n');
    const nul = promoteWith(standard(), {}, target, bashShell);
    expect(nul.status).toBe(1);
    expect(nul.stderr).toContain('promote: the parameter file contains a NUL byte or cannot be checked');
  });

  it('refuses to run inside the Taskoid checkout or outside any repository', () => {
    const inside = promoteWith(standard(), {}, source);
    expect(inside.status).toBe(1);
    expect(inside.stderr).toContain('not inside the Taskoid checkout');
    const outside = promoteWith(standard(), {}, box.bin);
    expect(outside.status).toBe(1);
    expect(outside.stderr).toContain('inside a clone of the production repository');
  });

  it('refuses a Taskoid checkout with uncommitted manifest changes', () => {
    writeFileSync(join(source, 'ops/k8s/base/app/extra.yaml'), 'kind: ConfigMap\n');
    const result = promoteWith(standard());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('uncommitted changes under ops/k8s or ops/backup');
    expect(existsSync(join(target, 'clusters'))).toBe(false);
  });

  describe('rollback-cutover.sh', () => {
    const rollback = (args: string[] = [], extra: Record<string, string> = {}): Outcome =>
      run(join(source, 'ops/k8s/scripts/rollback-cutover.sh'), ['--context', 'example', ...required(), ...args], { ...gitEnv(), STUB_REMOTE: remote, ...extra }, target);
    const sequence = (): string[] => calls().flatMap((line) => {
      const name = /get kustomizations\S+ (\S+) .*lastAppliedRevision/.exec(line)?.[1];
      if (name !== undefined) return [`read ${name}`];
      if (line.includes('get deployment taskoid-web')) return ['read taskoid-web'];
      return /^(flux|pnpm) |^kubectl .* scale /.test(line) ? [line] : [];
    });
    const RESUME = 'flux --context example resume kustomization taskoid-app --namespace taskoid-gitops';
    const SUSPEND = 'flux --context example suspend kustomization taskoid-app --namespace taskoid-gitops';
    const SCALE = 'kubectl --context example --namespace taskoid scale deployment taskoid-web --replicas=0';
    const PROBE = 'pnpm --dir';
    const STOPPED = 'taskoid-app is suspended and taskoid-web has zero replicas';
    const STOP = [SUSPEND, SCALE, 'read taskoid-web'];
    const UNVERIFIED = [
      'the state of taskoid-app is unverified. Before you retry, run both instant rollback commands again:',
      '  flux --context example suspend kustomization taskoid-app -n taskoid-gitops &&',
      '  kubectl --context example -n taskoid scale deployment taskoid-web --replicas=0',
    ].join('\n');

    beforeEach(() => {
      stub('kubectl', [
        'for arg in "$@"; do case "$arg" in taskoid-*) name="$arg" ;; esac; done',
        'case " $* " in',
        '  *".spec.suspend"*) printf \'%s\' "${STUB_SUSPENDED-true}"; exit 0 ;;',
        '  *".status.lastAppliedRevision"*)',
        '    if [ "$name" = "${STUB_STUCK:-}" ] || [ ! -e "$STUB_STDIN.$name" ]; then',
        '      : >"$STUB_STDIN.$name"',
        '      printf \'main@sha1:0000 True\'',
        '    else',
        '      printf \'main@sha1:%s %s\' "$(git -C "$STUB_REMOTE" rev-parse refs/heads/main)" "${STUB_READY:-True}"',
        '      [ "$name" != "${STUB_MOVE_AFTER:-}" ] || move-main',
        '    fi',
        '    exit "${STUB_APPLIED_STATUS:-0}" ;;',
        '  *" get deployment taskoid-web "*)',
        '    if [ -s "$STUB_STDIN.web" ]; then cat "$STUB_STDIN.web"; elif [ -e "$STUB_STDIN.resumed" ]; then printf \'%s\' "${STUB_WEB_RESUMED-0 }"; else printf \'%s\' "${STUB_WEB-0 }"; fi',
        '    exit "${STUB_WEB_STATUS:-0}" ;;',
        '  *" scale "*) [ -n "${STUB_WEB_STAYS:-}" ] || rm -f "$STUB_STDIN.web"; exit "${STUB_SCALE_STATUS:-0}" ;;',
        'esac',
        KUBECTL_STUB,
      ].join('\n'));
      stub('flux', 'case " $* " in *" resume "*) : >"$STUB_STDIN.resumed"; exit "${STUB_RESUME_STATUS:-0}" ;; *) [ ! -e "$STUB_STDIN.resumed" ] || [ -z "${STUB_LATE_SUSPEND_FAILS:-}" ] || exit 1; rm -f "$STUB_STDIN.resumed" ;; esac');
      stub('pnpm', '[ "${STUB_MOVE_AFTER:-}" != probe ] || move-main\nexit "${STUB_PROBE_STATUS:-0}"');
      stub('move-main', 'git -C "$STUB_REMOTE" update-ref refs/heads/main "$(git -C "$STUB_REMOTE" commit-tree -m other "refs/heads/main^{tree}")"');
    });

    describe.each(lifecycleShells)('temporary file lifecycle under %s', (shell) => {
      let tmp: string;
      const groupedRollback = (extra: Record<string, string> = {}, mask = '077'): Promise<Outcome> =>
        runInProcessGroup(join(source, 'ops/k8s/scripts/rollback-cutover.sh'), ['--context', 'example', ...required()], {
          ...gitEnv(), STUB_REMOTE: remote, TMPDIR: tmp, ...extra,
        }, target, shell, mask);

      beforeEach(() => {
        tmp = join(box.root, 'tmp');
        mkdirSync(tmp);
        stub('sleep', 'exit 0');
        writeFileSync(promote, '#!/bin/sh\nset -eu\ngit commit --allow-empty --quiet --no-gpg-sign --message promoted\ngit push --quiet origin HEAD:refs/heads/main\n');
        chmodSync(promote, 0o755);
      });

      it.each(lifecycleSignals)('cleans up after %s at parameter copy creation', async (signal) => {
        interruptCreation(1, signal);
        const result = await groupedRollback();
        expect(readdirSync(tmp)).toEqual([]);
        expect(result.status, result.stderr).toBe(1);
        expect(existsSync(`${box.stdin}.signal`), result.stderr).toBe(true);
        expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
        expect(readFileSync(`${box.stdin}.mktemp`, 'utf8')).toBe('1\n');
        expect(calls().filter((line) => /^(kubectl|flux|pnpm) /.test(line))).toEqual([]);
      });

      it.each(lifecycleSignals.flatMap((signal) => [false, true].map((suspended) => [signal, suspended] as const)))('cleans up despite %s during exit cleanup with suspension %s', async (signal, suspended) => {
        interruptCleanup('taskoid-rollback', signal);
        const result = await groupedRollback({ STUB_SUSPENDED: String(suspended) });
        expect(readdirSync(tmp)).toEqual([]);
        expect(result.status, result.stderr).toBe(suspended ? 0 : 1);
        expect(existsSync(`${box.stdin}.signal`), result.stderr).toBe(true);
        expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
        expect(calls().filter((line) => line.startsWith('rm ') && line.includes('/taskoid-rollback.'))).toHaveLength(1);
        if (suspended) expect(result.stdout).toContain('rollback-cutover: done');
        else expect(result.stderr).toContain('the Kustomization taskoid-app is not suspended');
      });

      it('cleans up when signalled at the early EXIT boundary', async () => {
        signalAtExitBoundary(join(source, 'ops/k8s/scripts/rollback-cutover.sh'));
        const result = await groupedRollback({ STUB_SUSPENDED: 'false' });
        expect(existsSync(`${box.stdin}.signal`), result.stderr).toBe(true);
        expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
        expect(result.status, result.stderr).toBe(1);
        expect(readdirSync(tmp)).toEqual([]);
      });

      it('stops the app when signalled at the on_exit boundary after resume', async () => {
        signalAtExitBoundary(join(source, 'ops/k8s/scripts/rollback-cutover.sh'), true);
        git(source, 'add', '--all');
        git(source, 'commit', '--quiet', '--no-gpg-sign', '--message', 'instrument exit boundary');
        RELEASE_SHA = git(source, 'rev-parse', 'HEAD');
        const result = await groupedRollback({ STUB_PROBE_STATUS: '1' });
        expect(existsSync(`${box.stdin}.signal`), result.stderr).toBe(true);
        expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain(STOPPED);
        expect(calls()).toContain(RESUME);
        expect(calls().filter((line) => line === SUSPEND)).toHaveLength(2);
        expect(readdirSync(tmp)).toEqual([]);
      });

      it('restores normal signal handling before the emergency app stop', async () => {
        stub('flux', [
          'case " $* " in',
          '  *" resume "*) : >"$STUB_STDIN.resumed" ;;',
          '  *" suspend "*) if [ -e "$STUB_STDIN.resumed" ]; then kill -s TERM "$STUB_PGID" || exit 9; printf sent >"$STUB_STDIN.signal"; fi ;;',
          'esac',
        ].join('\n'));
        const result = await groupedRollback({ STUB_PROBE_STATUS: '1' });
        expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
        expect(result.status).not.toBe(0);
        expect(result.status).not.toBe(1);
        expect(result.stderr).toContain('its state is unverified');
        expect(result.stderr).not.toContain(STOPPED);
      });

      it('reads good parameters with caller umask 277 just as with umask 077', async () => {
        const normal = await groupedRollback({ STUB_SUSPENDED: 'false' });
        const normalCalls = calls();
        writeFileSync(box.log, '');
        const restrictive = await groupedRollback({ STUB_SUSPENDED: 'false' }, '277');
        expect(readdirSync(tmp)).toEqual([]);
        expect(restrictive).toEqual(normal);
        expect(restrictive.status).toBe(1);
        expect(restrictive.stderr).toContain('the Kustomization taskoid-app is not suspended');
        expect(calls()).toEqual(normalCalls);
        expect(normalCalls).toEqual([
          'kubectl --context example --namespace taskoid-gitops get kustomizations.kustomize.toolkit.fluxcd.io taskoid-app --output jsonpath={.spec.suspend}',
        ]);
      });
    });

    it.each(['params.env', '-'])('refuses a NUL parameter file named %s before any cluster command', (name) => {
      writeFileSync(join(target, name), 'TASKOID_HOST=taskoid.\u0000example.test\n');
      params = name === '-' ? name : join(target, name);
      const result = rollback();
      expect(calls()).toEqual([]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('rollback-cutover: the parameter file contains a NUL byte or cannot be checked');
      expect(`${result.stdout}${result.stderr}`).not.toContain('taskoid.\u0000example.test');
      expect(`${result.stdout}${result.stderr}`).not.toContain('taskoid.example.test');
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each([
      ['a clean file', 'TASKOID_HOST=taskoid.example.test\n', 'cat\nexit 9'],
      ['a NUL file', 'TASKOID_HOST=taskoid.\u0000example.test\n', 'cat\nexit 9'],
      ['a NUL file with partial tr output', 'KUBE_API_ADDRESS=192.0.2.1\u00001\nTASKOID_HOST=taskoid.example.tax', `if [ "$1" = -d ]; then /bin/dd bs=1 count=60 2>/dev/null; exit 9; fi; exec "${which('tr')}" "$@"`],
    ])('refuses %s when tr fails before any cluster command', (_name, parameterFile, tr) => {
      writeFileSync(params, parameterFile);
      stub('git', `exec "${which('git')}" "$@"`);
      stub('tr', tr);
      const result = rollback();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('rollback-cutover: the parameter file contains a NUL byte or cannot be checked');
      expect(calls()).toEqual(['tr -d \\000']);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each(bashShells)('validates parameters without mutating shell locale variables in subshells under %s (#197)', (bashShell) => {
      stub('tr', `printf 'tr-lc-all=%s\\n' "\${LC_ALL:-}" >>"$STUB_LOG"\nexec "${realTr}" "$@"`);
      const scriptPath = join(source, 'ops/k8s/scripts/rollback-cutover.sh');
      const traced = spawnSync(bashShell, ['-x', scriptPath, '--context', 'example', ...required()], {
        encoding: 'utf8', env: env({ ...gitEnv(), STUB_REMOTE: remote, STUB_SUSPENDED: 'false', PS4: '+SUB=${BASH_SUBSHELL}:' }), cwd: target, timeout: 20_000,
      });
      expect(traced.status).toBe(1);
      expect(traced.stderr).toContain('the Kustomization taskoid-app is not suspended');
      expect(traced.stderr).not.toMatch(SUBSHELL_LOCALE_ASSIGNMENT);
      expect(calls()).toContain('tr-lc-all=C');

      writeFileSync(box.log, '');
      writeFileSync(params, 'TASKOID_HOST=taskoid.\u0000example.test\n');
      const nul = run(scriptPath, ['--context', 'example', ...required()], { ...gitEnv(), STUB_REMOTE: remote }, target, bashShell);
      expect(nul.status).toBe(1);
      expect(nul.stderr).toContain('rollback-cutover: the parameter file contains a NUL byte or cannot be checked');
      expect(calls().filter((line) => /^(kubectl|flux|pnpm) /.test(line))).toEqual([]);
    });

    it.each(['-', '-foo'])('reads the parameter file named %s passed by exactly that name before checking suspension', (name) => {
      writeFileSync(join(target, name), 'TASKOID_HOST=taskoid.example.test\n');
      params = name;
      const result = rollback([], { STUB_SUSPENDED: 'false' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('the Kustomization taskoid-app is not suspended; run the instant rollback first');
      expect(calls().filter((line) => line.startsWith('kubectl'))).toEqual([
        'kubectl --context example --namespace taskoid-gitops get kustomizations.kustomize.toolkit.fluxcd.io taskoid-app --output jsonpath={.spec.suspend}',
      ]);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
    });

    it.each(['directory', 'pipe'])('refuses a parameter %s before any cluster command', (kind) => {
      rmSync(params);
      if (kind === 'directory') mkdirSync(params);
      else expect(spawnSync('mkfifo', [params]).status).toBe(0);
      stub('git', `exec "${which('git')}" "$@"`);
      const result = rollback();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`rollback-cutover: cannot read the parameter file ${params}; it must be a regular file`);
      expect(calls()).toEqual([]);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each(['/dev/stdin', '/dev/./stdin', '//dev/fd/0', 'stdin-link'])('refuses a single NUL byte through %s before any cluster command', (name) => {
      writeFileSync(params, '\u0000');
      const input = openSync(params, 'r');
      const tmp = join(box.root, 'tmp');
      mkdirSync(tmp);
      if (name === 'stdin-link') {
        params = join(target, name);
        symlinkSync('/dev/stdin', params);
      } else params = name;
      stub('git', `exec "${which('git')}" "$@"`);
      try {
        const result = spawnSync('sh', [join(source, 'ops/k8s/scripts/rollback-cutover.sh'), '--context', 'example', ...required()], {
          encoding: 'utf8', env: env({ ...gitEnv(), TMPDIR: tmp }), cwd: target, timeout: 20_000, stdio: [input, 'pipe', 'pipe'],
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('rollback-cutover: the parameter file contains a NUL byte or cannot be checked');
        expect(calls()).toEqual([]);
        expect(existsSync(join(target, 'clusters'))).toBe(false);
        expect(readdirSync(tmp)).toEqual([]);
        expect(git(target, 'rev-list', '--all')).toBe('');
        expect(git(remote, 'rev-list', '--all')).toBe('');
      } finally {
        closeSync(input);
      }
    });

    it.each(['path', '/dev/stdin'])('reads a clean regular parameter file through %s before checking suspension', (name) => {
      const input = openSync(params, 'r');
      const tmp = join(box.root, 'tmp');
      mkdirSync(tmp);
      if (name === '/dev/stdin') params = name;
      try {
        const result = spawnSync('sh', [join(source, 'ops/k8s/scripts/rollback-cutover.sh'), '--context', 'example', ...required()], {
          encoding: 'utf8', env: env({ ...gitEnv(), TMPDIR: tmp, STUB_SUSPENDED: 'false' }), cwd: target, timeout: 20_000, stdio: [input, 'pipe', 'pipe'],
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('the Kustomization taskoid-app is not suspended; run the instant rollback first');
        expect(calls().filter((line) => line.startsWith('kubectl'))).toEqual([
          'kubectl --context example --namespace taskoid-gitops get kustomizations.kustomize.toolkit.fluxcd.io taskoid-app --output jsonpath={.spec.suspend}',
        ]);
        expect(sequence()).toEqual([]);
        expect(existsSync(join(target, 'clusters'))).toBe(false);
        expect(readdirSync(tmp)).toEqual([]);
      } finally {
        closeSync(input);
      }
    });

    it('refuses partial cat output before any cluster command', () => {
      const tmp = join(box.root, 'tmp');
      mkdirSync(tmp);
      stub('git', `exec "${which('git')}" "$@"`);
      stub('cat', '/bin/dd bs=1 count=12 2>/dev/null\nexit 9');
      const result = rollback([], { TMPDIR: tmp });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`rollback-cutover: cannot read the parameter file ${params}`);
      expect(calls()).toEqual(['cat ']);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
      expect(readdirSync(tmp)).toEqual([]);
      expect(git(target, 'rev-list', '--all')).toBe('');
      expect(git(remote, 'rev-list', '--all')).toBe('');
    });

    it.each([
      ['success', {}, 0],
      ['failure past the suspension check', { STUB_PROBE_STATUS: '1' }, 1],
    ] as const)('leaves no private parameter copy after %s', (_name, extra, status) => {
      const tmp = join(box.root, 'tmp');
      mkdirSync(tmp);
      const result = rollback([], { ...extra, TMPDIR: tmp });
      expect(result.status, result.stderr).toBe(status);
      if (status === 0) expect(result.stdout).toContain('rollback-cutover: done');
      else {
        expect(result.stderr).toContain('the outside probe failed');
        expect(result.stderr).toContain(STOPPED);
        expect(sequence().slice(-3)).toEqual(STOP);
      }
      expect(readdirSync(tmp)).toEqual([]);
    });

    it('resumes the app only after Flux applied the pushed baseline, then probes', () => {
      const result = rollback(['--with-tailnet']);
      expect(result.status, result.stderr).toBe(0);
      expect(kustomized()).toEqual(['data', 'migrate', 'app', 'tailnet']);
      expect(git(target, 'log', '-1', '--format=%B')).toContain('Auth stage: baseline');
      expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(git(target, 'rev-parse', 'HEAD'));
      expect(sequence()).toEqual([
        ...STOP,
        'read taskoid-data',
        'read taskoid-data',
        'read taskoid-migrate',
        'read taskoid-migrate',
        RESUME,
        'read taskoid-app',
        'read taskoid-app',
        'read taskoid-web',
        `pnpm --dir ${source} run k8s:rollback-drill -- --probe https://taskoid.example.test`,
      ]);
    });

    it('stops the own-accounts stage in place and probes that stage', () => {
      const result = rollback(['--own-accounts']);
      expect(result.status, result.stderr).toBe(0);
      expect(kustomized()).toEqual(['data', 'migrate-own-accounts', 'app-own-accounts-stopped']);
      expect(git(target, 'log', '-1', '--format=%B')).toContain('Auth stage: own-accounts (stopped)');
      expect(sequence().at(-1)).toBe(`pnpm --dir ${source} run k8s:rollback-drill -- --auth-stage own-accounts --probe https://taskoid.example.test`);
    });

    it('refuses own accounts together with a tailnet listener before touching anything', () => {
      expect(rollback(['--own-accounts', '--with-tailnet']).status).toBe(2);
      expect(rollback(['--own-accounts', '--without-tailnet']).status).toBe(2);
      expect(rollback(['--with-tailnet', '--without-tailnet']).status).toBe(2);
      expect(calls()).toEqual([]);
    });

    it('renders no tailnet listener without the flag', () => {
      expect(rollback().status).toBe(0);
      expect(kustomized()).toEqual(['data', 'migrate', 'app']);
    });

    it('forwards --without-tailnet to remove an existing listener', () => {
      expect(promoteWith([...standard(), '--with-tailnet']).status).toBe(0);
      const removed = rollback(['--without-tailnet']);
      expect(removed.status, removed.stderr).toBe(0);
      expect(existsSync(join(target, 'clusters/prod-1/taskoid/app/tailnet.yaml'))).toBe(false);
    });

    it.each(['sh', ...(which('/bin/dash') === '' ? [] : ['/bin/dash'])])('prints an executable, shell-quoted promote command for --own-accounts with spaces and quotes in paths under %s', (shell) => {
      const quotedSource = join(box.root, "source 'with space'");
      for (const dir of ['ops/k8s', 'ops/backup']) cpSync(join(repoRoot, dir), join(quotedSource, dir), { recursive: true });
      mkdirSync(join(quotedSource, 'scripts'));
      cpSync(join(repoRoot, 'scripts/promote-render.ts'), join(quotedSource, 'scripts/promote-render.ts'));
      symlinkSync(join(repoRoot, 'node_modules'), join(quotedSource, 'node_modules'), 'dir');
      git(quotedSource, 'init', '--quiet', '--initial-branch', 'main');
      git(quotedSource, 'add', '--all');
      git(quotedSource, 'commit', '--quiet', '--no-gpg-sign', '--message', 'quoted source');
      const quotedSha = git(quotedSource, 'rev-parse', 'HEAD');

      const quotedParamsDir = join(box.root, "params 'dir'");
      mkdirSync(quotedParamsDir);
      const quotedParamsAbs = join(quotedParamsDir, "my 'params'.env");
      writeFileSync(quotedParamsAbs, 'TASKOID_HOST=taskoid.example.test\n');
      const quotedParamsRel = "../params 'dir'/my 'params'.env";

      const seed = run(join(quotedSource, 'ops/k8s/scripts/promote.sh'), ['--digest', DIGEST, '--sha', quotedSha, '--params', quotedParamsRel, '--auth-stage', 'baseline', '--with-tailnet'], gitEnv(), target, shell);
      expect(seed.status, seed.stderr).toBe(0);

      const rollbackArgs = ['--context', 'example', '--digest', DIGEST, '--sha', quotedSha, '--params', quotedParamsRel, '--own-accounts'];
      const refused = run(join(quotedSource, 'ops/k8s/scripts/rollback-cutover.sh'), rollbackArgs, { ...gitEnv(), STUB_REMOTE: remote }, target, shell);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('Run this in the production clone, then run the same rollback command again:');
      expect(refused.stderr).not.toContain('--with-tailnet');
      expect(refused.stderr).toContain(STOPPED);
      expect(existsSync(join(target, 'clusters/prod-1/taskoid/app/tailnet.yaml'))).toBe(true);

      const printed = refused.stderr.split('\n').find((line) => line.includes('promote.sh') && line.includes('--without-tailnet'))?.trim() ?? '';
      expect(printed).toContain(quotedParamsAbs.replaceAll("'", "'\\''"));
      const promoted = spawnSync(shell, ['-c', printed], { encoding: 'utf8', env: env({ ...gitEnv(), STUB_REMOTE: remote }), cwd: target });
      expect(promoted.status, promoted.stderr).toBe(0);
      expect(existsSync(join(target, 'clusters/prod-1/taskoid/app/tailnet.yaml'))).toBe(false);
      expect(rendered('app')).toContain('name: app-own-accounts-stopped\n');

      const completed = run(join(quotedSource, 'ops/k8s/scripts/rollback-cutover.sh'), rollbackArgs, { ...gitEnv(), STUB_REMOTE: remote }, target, shell);
      expect(completed.status, completed.stderr).toBe(0);
      expect(completed.stdout).toContain('rollback-cutover: done');
      expect(existsSync(join(target, 'clusters/prod-1/taskoid/app/tailnet.yaml'))).toBe(false);
      expect(calls()).toContain(RESUME);
      expect(sequence().at(-1)).toBe(`pnpm --dir ${quotedSource} run k8s:rollback-drill -- --auth-stage own-accounts --probe https://taskoid.example.test`);
    });

    it('keeps the app suspended after a failed push and finishes on a retry', () => {
      rejectPushes();
      const failed = rollback();
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain(STOPPED);
      expect(sequence()).toEqual([...STOP, ...STOP]);
      const head = git(target, 'rev-parse', 'HEAD');

      acceptPushes();
      const retried = rollback();
      expect(retried.status, retried.stderr).toBe(0);
      expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(head);
      expect(sequence()).toContain(RESUME);
    });

    it.each([
      ['stops the replica again', {}, STOPPED, UNVERIFIED],
      ['calls the state unverified when the replica stays', { STUB_WEB_STAYS: '1' }, UNVERIFIED, STOPPED],
    ])('reads the replicas again after a failed push that a late reconciliation overtook: %s', (_name, extra, state, wrong) => {
      stub('sleep', 'exit 0');
      rejectPushes('printf \'1 1\' >"$STUB_STDIN.web"');
      const result = rollback([], extra);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(state);
      expect(result.stderr).not.toContain(wrong);
      expect(sequence().slice(0, 6)).toEqual([...STOP, ...STOP]);
    }, 30_000);

    it.each([
      ['Flux never applies the commit to taskoid-data', { STUB_STUCK: 'taskoid-data' }, 'taskoid-data is not ready at'],
      ['Flux never applies the commit to taskoid-migrate', { STUB_STUCK: 'taskoid-migrate' }, 'taskoid-migrate is not ready at'],
      ['the commit is applied but not ready', { STUB_READY: 'False' }, 'taskoid-data is not ready at'],
      ['kubectl prints the ready revision but fails', { STUB_APPLIED_STATUS: '1' }, 'taskoid-data is not ready at'],
    ])('never resumes the app when %s', (_name, extra, message) => {
      stub('sleep', 'exit 0');
      const result = rollback([], extra);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stderr).toContain(STOPPED);
      expect(sequence()).not.toContain(RESUME);
    }, 30_000);

    it('never resumes the app from a clone on another branch', () => {
      git(target, 'checkout', '--quiet', '-b', 'side');
      const result = rollback();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('the production clone is not on main');
      expect(result.stderr).toContain(STOPPED);
      expect(sequence()).toEqual([...STOP, ...STOP]);
    });

    it.each([
      ['the scale is refused', { STUB_SCALE_STATUS: '1' }],
      ['web pods keep running', { STUB_WEB: '0 1' }],
      ['the web replica count cannot be read', { STUB_WEB: '' }],
      ['kubectl prints zero replicas but fails', { STUB_WEB: '0 0', STUB_WEB_STATUS: '1' }],
    ])('promotes nothing when %s', (_name, extra) => {
      stub('sleep', 'exit 0');
      const result = rollback([], extra);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('taskoid-web is not confirmed at zero replicas');
      expect(result.stderr).toContain(UNVERIFIED);
      expect(existsSync(join(target, 'clusters'))).toBe(false);
    }, 30_000);

    it('does not resume the app when main moved after Flux applied the baseline', () => {
      const result = rollback([], { STUB_MOVE_AFTER: 'taskoid-migrate' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('is not confirmed at');
      expect(result.stderr).toContain(STOPPED);
      expect(sequence()).not.toContain(RESUME);
    });

    it.each([
      ['before the resume', 'taskoid-migrate', false],
      ['inside the wait loop', 'resumed', true],
    ] as const)('rejects a failed main read that prints the expected SHA %s', (_name, marker, resumed) => {
      const realGit = which('git');
      stub('git', [
        'case "$1" in',
        '  ls-remote)',
        `    "${realGit}" "$@" || exit $?`,
        `    [ ! -e "$STUB_STDIN.${marker}" ] || exit 1`,
        '    exit 0 ;;',
        'esac',
        `exec "${realGit}" "$@"`,
      ].join('\n'));
      const result = rollback();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('main of the production repository is not confirmed at');
      expect(result.stderr).toContain(STOPPED);
      expect(result.stdout).not.toContain('rollback-cutover: done');
      expect(sequence()).toEqual([
        ...STOP,
        'read taskoid-data',
        'read taskoid-data',
        'read taskoid-migrate',
        'read taskoid-migrate',
        ...(resumed ? [RESUME] : []),
        ...STOP,
      ]);
    });

    it.each<readonly [string, Record<string, string>, string, boolean]>([
      ['main moves before the web check', { STUB_MOVE_AFTER: 'taskoid-app' }, 'is not confirmed at', false],
      ['main moves during the probe', { STUB_MOVE_AFTER: 'probe' }, 'is not confirmed at', true],
      ['main moves during a probe that fails', { STUB_MOVE_AFTER: 'probe', STUB_PROBE_STATUS: '1' }, 'is not confirmed at', true],
      ['the resume fails or loses its reply', { STUB_RESUME_STATUS: '1' }, 'the resume of taskoid-app is not confirmed', false],
      ['web replicas remain after the resume', { STUB_WEB_RESUMED: '1 1' }, 'taskoid-web still has replicas', false],
      ['the probe fails', { STUB_PROBE_STATUS: '1' }, 'the outside probe failed', true],
    ])('stops the app again when %s', (_name, extra, message, probed) => {
      stub('sleep', 'exit 0');
      const result = rollback([], extra);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stderr).toContain(STOPPED);
      expect(result.stdout).not.toContain('rollback-cutover: done');
      expect(sequence().slice(-3)).toEqual(STOP);
      expect(sequence().some((line) => line.startsWith(PROBE))).toBe(probed);
    }, 60_000);

    it.each<readonly [string, Record<string, string>]>([
      ['the resume', { STUB_RESUME_STATUS: '1' }],
      ['the probe', { STUB_PROBE_STATUS: '1' }],
    ])('calls the state unverified when the app cannot be suspended again after %s failed', (_name, extra) => {
      const result = rollback([], { ...extra, STUB_LATE_SUSPEND_FAILS: '1' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(UNVERIFIED);
      expect(result.stderr).not.toContain(STOPPED);
      expect(sequence().at(-1)).toBe(SUSPEND);
    });

    it('promotes nothing while the app is not suspended', () => {
      const result = rollback([], { STUB_SUSPENDED: 'false' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('run the instant rollback first');
      expect(existsSync(join(target, 'clusters'))).toBe(false);
    });

    it('refuses an unknown argument before touching anything', () => {
      expect(rollback(['[--with-tailnet]']).status).toBe(2);
      expect(calls()).toEqual([]);
    });
  });
});

describe('runbook command blocks', () => {
  const block = (first: string): string => {
    const found = [...readFileSync(join(repoRoot, 'ops/k8s/README.md'), 'utf8').matchAll(/^```bash\n([\s\S]*?)^```$/gm)]
      .map((match) => match[1] ?? '')
      .filter((body) => body.startsWith(first));
    expect(found).toHaveLength(1);
    return (found[0] ?? '').replace(/<[A-Za-z_]+>/g, 'example');
  };

  it.each([
    ['a refused suspend does not reach the scale', 'flux --context <context> suspend', 'flux --context example suspend'],
    ['a failed Flux check does not reach the issuer', 'flux --context <context> check', 'flux --context example check'],
  ])('%s', (_name, first, failing) => {
    const script = join(box.root, 'block.sh');
    writeFileSync(script, block(first));
    stub('flux', '');
    stub('kubectl', '');
    expect(run(script, []).status).toBe(0);
    expect(calls()).toHaveLength(2);

    writeFileSync(box.log, '');
    stub('flux', 'exit 1');
    stub('kubectl', 'exit 1');
    expect(run(script, []).status).toBe(1);
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toContain(failing);
  });
});

describe('restore into a managed database (runbook §7)', () => {
  it.each(['', 'sha256sum', 'gpg', 'kubectl'])('fails when %j fails and leaves no decrypted dump behind', (broken) => {
    const block = /^```bash\n(\([\s\S]*?database-shell\.sh[^\n]*--restore[\s\S]*?^\)\n)```$/m.exec(readFileSync(join(repoRoot, 'ops/k8s/README.md'), 'utf8'))?.[1] ?? '';
    expect(block).not.toBe('');
    const script = join(box.root, 'restore.sh');
    writeFileSync(script, block.replaceAll('<file>', 'dump.gpg').replace('<context>', 'ctx'));
    for (const name of ['sha256sum', 'gpg', 'kubectl']) stub(name, name === broken ? 'exit 7' : '');
    const work = join(box.root, 'work');
    stub('mktemp', `mkdir -p '${work}'; printf '%s\\n' '${work}'`);
    if (broken !== 'gpg') stub('gpg', 'printf plain >"$2"');
    const result = run(script, [], {}, repoRoot);
    expect(result.status === 0).toBe(broken === '');
    expect(existsSync(work)).toBe(false);
    if (broken === 'sha256sum' || broken === 'gpg') expect(calls().some((line) => line.startsWith('kubectl'))).toBe(false);
  });
});

describe('create-secrets.sh', () => {
  const script = k8sScript('create-secrets.sh');
  const VAULT = { TASKOID_OP_VAULT: 'Vault' };
  const VALID_DATABASE_URL = 'postgres://taskoid_app:synthetic-pass@example-database:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt';

  beforeEach(() => {
    stub('op', [
      '[ -z "${STUB_EMPTY_READ:-}" ] || exit 0',
      'case "$3" in',
      '  */DATABASE_URL) printf \'%s\' "${STUB_DATABASE_URL:-postgres://taskoid_app:synthetic-pass@example-database:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt}" ;;',
      '  *.taskoid-registry/.dockerconfigjson)',
      '    if [ -n "${STUB_REGISTRY_ABSENT:-}" ]; then',
      '      item="${3#op://*/}"; item="${item%/*}"',
      '      printf \'[ERROR] 2026/12/28 00:00:00 "%s" isn\\047t an item in the "Vault" vault\\n\' "$item" >&2',
      '      exit 1',
      '    fi',
      '    if [ -n "${STUB_REGISTRY_ERR:-}" ]; then',
      '      printf \'%s\\n\' "$STUB_REGISTRY_ERR" >&2',
      '      exit 1',
      '    fi',
      '    printf \'plain-%s\' "${3##*/}" ;;',
      '  *) printf \'plain-%s\' "${3##*/}" ;;',
      'esac',
    ].join('\n'));
  });

  it('lists the contract without reading a value', () => {
    const plain = run(script, ['--list']);
    const tailnet = run(script, ['--list', '--with-tailnet'], { TASKOID_APP_ENV_OPTIONAL_KEYS: 'SENTRY_DSN' });
    expect(plain.status).toBe(0);
    expect(plain.stdout.split('\n')).toContain('taskoid/taskoid-migrate-env DATABASE_URL');
    expect(plain.stdout.split('\n').filter((line) => line.startsWith('taskoid/taskoid-app-env '))).toEqual([
      'taskoid/taskoid-app-env BETTER_AUTH_SECRET', 'taskoid/taskoid-app-env DATABASE_URL',
      'taskoid/taskoid-app-env TOGETHER_OIDC_CLIENT_SECRET', 'taskoid/taskoid-app-env TOKEN_PEPPERS',
    ]);
    expect(plain.stdout).not.toContain('taskoid-tailscale-auth');
    const added = tailnet.stdout.trim().split('\n').filter((line) => !plain.stdout.split('\n').includes(line));
    expect(added.sort()).toEqual(['taskoid/taskoid-app-env SENTRY_DSN', 'taskoid/taskoid-tailscale-auth TS_AUTHKEY']);
    expect(calls()).toEqual([]);
  });

  it('leaves the Together client secret out for the own-accounts stage', () => {
    const lines = (args: string[]): string[] => run(script, ['--list', ...args]).stdout.trim().split('\n');
    const own = lines(['--own-accounts']);
    expect(lines([]).filter((line) => !own.includes(line))).toEqual(['taskoid/taskoid-app-env TOGETHER_OIDC_CLIENT_SECRET']);
    expect(run(script, ['--list', '--own-accounts', '--with-tailnet']).status).toBe(2);
    const applied = run(script, ['--context', 'ctx', '--own-accounts', '--only', 'taskoid/taskoid-app-env'], VAULT);
    expect(applied.stdout).toBe('applied taskoid/taskoid-app-env: BETTER_AUTH_SECRET DATABASE_URL TOKEN_PEPPERS\n');
    expect(calls().filter((line) => line.includes('TOGETHER'))).toEqual([]);
  });

  it('pipes one Secret to kubectl on stdin and keeps the value out of every command line', () => {
    const result = run(script, ['--context', 'ctx', '--only', 'taskoid/taskoid-migrate-env'], VAULT);
    expect(result.status, result.stderr).toBe(0);
    expect(calls()).toEqual([
      'op read --no-newline op://Vault/prod-1.taskoid.taskoid-migrate-env/DATABASE_URL',
      'kubectl --context ctx apply --server-side --field-manager taskoid-create-secrets -f -',
    ]);
    const [secret] = appliedSecrets();
    expect(secret?.metadata).toEqual({ name: 'taskoid-migrate-env', namespace: 'taskoid' });
    expect(decoded(secret, 'DATABASE_URL')).toBe(VALID_DATABASE_URL);
    expect(result.stdout).toBe('applied taskoid/taskoid-migrate-env: DATABASE_URL\n');
    expect(`${result.stdout}${result.stderr}${readFileSync(box.log, 'utf8')}`).not.toMatch(/synthetic-pass|example-database|cGxhaW4t/);
  });

  it('creates the whole contract and an empty tailnet state Secret', () => {
    const result = run(script, ['--context', 'ctx', '--with-tailnet'], { ...VAULT, TASKOID_OP_ITEM_PREFIX: 'rehearsal' });
    expect(result.status, result.stderr).toBe(0);
    const secrets = appliedSecrets();
    expect(secrets.map((secret) => `${secret.metadata.namespace}/${secret.metadata.name}`)).toEqual([
      'taskoid/taskoid-app-env', 'taskoid/taskoid-migrate-env', 'taskoid/taskoid-registry',
      'taskoid-gitops/taskoid-git', 'taskoid-gitops/taskoid-release-signers',
      'taskoid/taskoid-tailscale-auth', 'taskoid/taskoid-tailscale-state',
    ]);
    expect(secrets.filter((secret) => secret.metadata.name === 'taskoid-registry').map((secret) => [secret.type, Object.keys(secret.data)]))
      .toEqual([['kubernetes.io/dockerconfigjson', ['.dockerconfigjson']]]);
    expect(secrets.at(-1)?.data).toEqual({});
    expect(calls()).toContain('op read --no-newline op://Vault/rehearsal.taskoid.taskoid-migrate-env/DATABASE_URL');
    expect(calls().at(-1)).toBe('kubectl --context ctx create -f -');
    expect(calls().filter((line) => line.startsWith('kubectl')).every((line) => line.startsWith('kubectl --context ctx '))).toBe(true);
  });

  it('skips optional taskoid/taskoid-registry when absent and still creates taskoid-gitops Secrets', () => {
    const result = run(script, ['--context', 'ctx'], { ...VAULT, STUB_REGISTRY_ABSENT: '1' });
    expect(result.status, result.stderr).toBe(0);
    expect(appliedSecrets().map((secret) => `${secret.metadata.namespace}/${secret.metadata.name}`)).toEqual([
      'taskoid/taskoid-app-env', 'taskoid/taskoid-migrate-env',
      'taskoid-gitops/taskoid-git', 'taskoid-gitops/taskoid-release-signers',
    ]);
    expect(result.stdout).toMatch(/skipped taskoid\/taskoid-registry/i);
  });

  it.each([
    ['vault not found', '[ERROR] 2026/12/28 00:00:00 "Vault" isn\'t a vault'],
    ['missing field on existing item', '[ERROR] 2026/12/28 00:00:00 "prod-1.taskoid.taskoid-registry" doesn\'t have a field ".dockerconfigjson"'],
    ['authentication failure', '[ERROR] 2026/12/28 00:00:00 account is not signed in'],
    ['network failure', '[ERROR] 2026/12/28 00:00:00 Post "https://my.1password.com": dial tcp: connection refused'],
    ['timeout naming item not found', '[ERROR] 2026/12/28 00:00:00 request timeout: item "prod-1.taskoid.taskoid-registry" not found'],
  ])('fails closed and shows reader stderr when reading taskoid/taskoid-registry fails with %s', (_name, stderr) => {
    const result = run(script, ['--context', 'ctx'], { ...VAULT, STUB_REGISTRY_ERR: stderr });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(stderr);
    expect(result.stderr).toContain('cannot read op://Vault/prod-1.taskoid.taskoid-registry/.dockerconfigjson');
    expect(appliedSecrets().map((secret) => `${secret.metadata.namespace}/${secret.metadata.name}`)).toEqual([
      'taskoid/taskoid-app-env', 'taskoid/taskoid-migrate-env',
    ]);
  });

  it('refuses --only taskoid/taskoid-registry when the optional item is absent', () => {
    const result = run(script, ['--context', 'ctx', '--only', 'taskoid/taskoid-registry'], { ...VAULT, STUB_REGISTRY_ABSENT: '1' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('isn\'t an item in the "Vault" vault');
    expect(result.stderr).toContain('cannot read op://Vault/prod-1.taskoid.taskoid-registry/.dockerconfigjson');
    expect(appliedSecrets()).toEqual([]);
  });

  it('refuses a missing required item even when op reports item not found', () => {
    stub('op', 'printf \'[ERROR] 2026/12/28 00:00:00 "prod-1.taskoid.taskoid-migrate-env" isn\\047t an item in the "Vault" vault\\n\' >&2; exit 1');
    const result = run(script, ['--context', 'ctx', '--only', 'taskoid/taskoid-migrate-env'], VAULT);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('isn\'t an item in the "Vault" vault');
    expect(result.stderr).toContain('cannot read op://Vault/prod-1.taskoid.taskoid-migrate-env/DATABASE_URL');
    expect(appliedSecrets()).toEqual([]);
  });

  it('unsets exported internal secret variables so child processes never inherit them', () => {
    const seenEnv = join(box.root, 'kubectl.env');
    stub('kubectl', `printf 'raw=%s\\nvalue=%s\\ndata=%s\\nencoded=%s\\n' "\${raw:-}" "\${value:-}" "\${data:-}" "\${encoded:-}" >"${seenEnv}"\ncat >>"$STUB_STDIN"`);
    const result = run(script, ['--context', 'ctx', '--only', 'taskoid/taskoid-migrate-env'], {
      ...VAULT, raw: 'exported-raw', value: 'exported-value', data: 'exported-data', encoded: 'exported-encoded',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(seenEnv, 'utf8')).toBe('raw=\nvalue=\ndata=\nencoded=\n');
  });

  it('removes its temporary error file on success, failure and signal', async () => {
    const tmp = join(box.root, 'tmp');
    mkdirSync(tmp);
    expect(run(script, ['--context', 'ctx', '--only', 'taskoid/taskoid-migrate-env'], { ...VAULT, TMPDIR: tmp }).status).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);

    expect(run(script, ['--context', 'ctx', '--only', 'taskoid/taskoid-migrate-env'], { ...VAULT, TMPDIR: tmp, STUB_EMPTY_READ: '1' }).status).toBe(1);
    expect(readdirSync(tmp)).toEqual([]);

    stub('op', 'kill -s TERM -- "-$STUB_PGID" || exit 9; sleep 5');
    const signalled = await runInProcessGroup(script, ['--context', 'ctx', '--only', 'taskoid/taskoid-migrate-env'], { ...VAULT, TMPDIR: tmp }, box.root, 'sh');
    expect(signalled.status).toBe(1);
    expect(readdirSync(tmp)).toEqual([]);
  });

  describe('DATABASE_URL TLS verification guard', () => {
    const validUrls = [
      ['standard postgres URL', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['postgresql scheme with allowed options', 'postgresql://u:secret-pw@db.internal:5432/taskoid?connect_timeout=5&application_name=taskoid&sslrootcert=/database-ca/ca.crt&sslmode=verify-full'],
      ['percent-encoded sslrootcert value with literal keys', 'postgresql://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=%2Fdatabase-ca%2Fca.crt'],
      ['DNS host starting with digits and without a port', 'postgres://u:secret-pw@1db.2prod.internal/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['single-label DNS host starting with a digit and without a port', 'postgresql://u:secret-pw@1db/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
    ] as const;

    const verifyLibpqSslRequest = async (url: string, missingCa: string): Promise<void> => {
      const psql = which('psql');
      if (psql === '') return;
      const chunks: Buffer[] = [];
      const server = createServer((socket) => {
        socket.once('data', (chunk) => {
          chunks.push(chunk);
          socket.write('S');
          socket.end();
        });
      });
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
      try {
        const address = server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 0;
        const targetUrl = url
          .replace(/@[^/]+\//, `@127.0.0.1:${String(port)}/`)
          .replaceAll('/database-ca/ca.crt', missingCa)
          .replaceAll('%2Fdatabase-ca%2Fca.crt', encodeURIComponent(missingCa));
        const child = spawn(psql, ['--dbname', targetUrl], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
        const [code] = await once(child, 'close');
        expect(code).not.toBe(0);
        expect(Buffer.concat(chunks).toString('hex')).toBe('0000000804d2162f');
        expect(stderr).toContain(`root certificate file "${missingCa}" does not exist`);
      } finally {
        server.close();
      }
    };

    it.each(validUrls)('accepts %s for both app and migrate secrets', async (_name, url) => {
      const pgParse = z.custom<(source: string) => Record<string, unknown>>((value) => typeof value === 'function')
        .parse(createRequire(createRequire(import.meta.url).resolve('pg'))('pg-connection-string'));
      const caPath = join(box.root, 'ca.crt');
      writeFileSync(caPath, 'synthetic-ca\n');
      const pgConfig = pgParse(url.replaceAll('/database-ca/ca.crt', caPath).replaceAll('%2Fdatabase-ca%2Fca.crt', encodeURIComponent(caPath)));
      expect(pgConfig['sslmode']).toBe('verify-full');
      expect(pgConfig['sslrootcert']).toBe(caPath);
      expect(pgConfig['ssl']).toEqual({ ca: 'synthetic-ca\n' });
      await verifyLibpqSslRequest(url, join(box.root, 'missing-ca.crt'));

      for (const secret of ['taskoid/taskoid-app-env', 'taskoid/taskoid-migrate-env']) {
        writeFileSync(box.stdin, '');
        const result = run(script, ['--context', 'ctx', '--only', secret], { ...VAULT, STUB_DATABASE_URL: url });
        expect(result.status, result.stderr).toBe(0);
        expect(decoded(appliedSecrets()[0], 'DATABASE_URL')).toBe(url);
        await letVitestReport();
      }
    });

    it.each([
      ['no query string', 'postgres://u:secret-pw@db.internal:5432/taskoid'],
      ['IPv4 literal host', 'postgres://u:secret-pw@127.0.0.1:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['IPv4 decimal shorthand host', 'postgres://u:secret-pw@2130706433:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['IPv4 hex literal host', 'postgres://u:secret-pw@0x7f000001:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['IPv6 literal host', 'postgres://u:secret-pw@[::1]:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['empty user before password', 'postgres://:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['empty userinfo before @', 'postgres://@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['missing userinfo', 'postgres://db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['second @ in authority', 'postgres://u:secret-pw@extra@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['port 0', 'postgres://u:secret-pw@db.internal:0/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['port above 65535', 'postgres://u:secret-pw@db.internal:65536/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['port with leading zero', 'postgres://u:secret-pw@db.internal:05432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['empty query part (&&)', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&&sslrootcert=/database-ca/ca.crt'],
      ['leading & in query', 'postgres://u:secret-pw@db.internal:5432/taskoid?&sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['trailing & in query', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&'],
      ['percent-encoded slash (%2F) in database name', 'postgres://u:secret-pw@db.internal:5432/taskoid%2Fother?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['lowercase percent-encoded slash (%2f) in database name', 'postgres://u:secret-pw@db.internal:5432/taskoid%2fother?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['missing database name with slash', 'postgres://u:secret-pw@db.internal:5432/?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['missing database name without slash', 'postgres://u:secret-pw@db.internal:5432?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['missing sslmode', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslrootcert=/database-ca/ca.crt'],
      ['missing sslrootcert', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full'],
      ['sslmode=disable', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=disable&sslrootcert=/database-ca/ca.crt'],
      ['sslmode=prefer', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=prefer&sslrootcert=/database-ca/ca.crt'],
      ['sslmode=require', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=require&sslrootcert=/database-ca/ca.crt'],
      ['sslmode=verify-ca', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-ca&sslrootcert=/database-ca/ca.crt'],
      ['sslmode=no-verify', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=no-verify&sslrootcert=/database-ca/ca.crt'],
      ['wrong sslrootcert path', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/etc/ssl/ca.crt'],
      ['uppercase SSLMODE key', 'postgres://u:secret-pw@db.internal:5432/taskoid?SSLMODE=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['mixed-case SslMode key', 'postgres://u:secret-pw@db.internal:5432/taskoid?SslMode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['uppercase VERIFY-FULL value', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=VERIFY-FULL&sslrootcert=/database-ca/ca.crt'],
      ['uppercase SSLROOTCERT key', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&SSLROOTCERT=/database-ca/ca.crt'],
      ['wrong case sslrootcert path', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/DATABASE-CA/ca.crt'],
      ['uppercase POSTGRES scheme', 'POSTGRES://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['percent-encoded key name', 'postgresql://u:secret-pw@db.internal:5432/taskoid?%73slmode=%76erify-full&sslrootcert=%2Fdatabase-ca%2Fca.crt'],
      ['raw percent in userinfo with encoded option names', 'postgres://u:secret-pw%w@db.internal/taskoid?ssl%6Dode=verify-full&sslr%6Fotcert=/database-ca/ca.crt'],
      ['raw percent in userinfo with literal options', 'postgres://u:secret-pw%w@db.internal/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['requiressl=0', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&requiressl=0'],
      ['percent-encoded requiressl=0', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&%72equiressl=0'],
      ['requiressl=1', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&requiressl=1'],
      ['host query multi-host with socket', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&host=localhost,/tmp/x'],
      ['multi-host authority with percent-encoded socket', 'postgres://u:secret-pw@h1,%2Ftmp%2Fx/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['multi-host authority with comma', 'postgres://u:secret-pw@h1,h2/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['empty host query param', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&host='],
      ['abstract socket host query param', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&host=@x'],
      ['gssencmode=require', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&gssencmode=require'],
      ['repeated sslmode trailing disable', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslmode=disable&sslrootcert=/database-ca/ca.crt'],
      ['repeated sslmode leading disable', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=disable&sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['repeated sslmode identical', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['repeated sslmode via percent-encoding', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&%73slmode=disable&sslrootcert=/database-ca/ca.crt'],
      ['repeated sslmode via uppercase alias', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&SSLMODE=disable&sslrootcert=/database-ca/ca.crt'],
      ['repeated sslrootcert', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&sslrootcert=/tmp/other.crt'],
      ['double percent-encoded sslrootcert', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=%252Fdatabase-ca%252Fca.crt'],
      ['encoded & and = hiding params', 'postgres://u:secret-pw@db.internal:5432/taskoid?application_name=1%26sslmode%3Dverify-full%26sslrootcert%3D/database-ca/ca.crt'],
      ['malformed percent escape in query', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&application_name=%ZZ'],
      ['ssl=0 override', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&ssl=0'],
      ['ssl=no-verify override', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&ssl=no-verify'],
      ['uselibpqcompat override', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&uselibpqcompat=true'],
      ['unix socket host query param', 'postgres://u:secret-pw@db.internal:5432/taskoid?host=/var/run/postgresql&sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['unix socket percent-encoded host', 'postgres://u:secret-pw@%2Fvar%2Frun%2Fpostgresql/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt'],
      ['fragment on allowed option', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&application_name=app#frag'],
      ['trailing newline after allowed option', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&application_name=app\n'],
      ['percent-encoded NUL in allowed option', 'postgres://u:secret-pw@db.internal:5432/taskoid?sslmode=verify-full&sslrootcert=/database-ca/ca.crt&application_name=a%00b'],
      ['libpq keyword-value string', 'host=db.internal dbname=taskoid password=secret-pw sslmode=verify-full sslrootcert=/database-ca/ca.crt'],
    ])('refuses %s on both app and migrate secrets without printing the URL', async (_name, url) => {
      for (const secret of ['taskoid/taskoid-app-env', 'taskoid/taskoid-migrate-env']) {
        writeFileSync(box.log, '');
        writeFileSync(box.stdin, '');
        const result = run(script, ['--context', 'ctx', '--only', secret], { ...VAULT, STUB_DATABASE_URL: url });
        expect(result.status, `${secret}: ${result.stdout}${result.stderr}`).toBe(1);
        expect(result.stderr).toContain('database name');
        expect(result.stderr).toContain('sslmode=verify-full');
        expect(result.stderr).toContain('/database-ca/ca.crt');
        const combined = `${result.stdout}${result.stderr}${readFileSync(box.log, 'utf8')}`;
        expect(combined).not.toContain('secret-pw');
        expect(combined).not.toContain('db.internal');
        expect(combined).not.toContain('h1,');
        expect(combined).not.toContain(url);
        expect(appliedSecrets()).toEqual([]);
        await letVitestReport();
      }
    });
  });

  it.each([
    ['an empty or unreadable value', ['--context', 'ctx', '--only', 'taskoid/taskoid-migrate-env'], { ...VAULT, STUB_EMPTY_READ: '1' }, 1, 'cannot read op://Vault/prod-1.taskoid.taskoid-migrate-env/DATABASE_URL'],
    ['a missing vault name', ['--context', 'ctx'], {}, 1, 'TASKOID_OP_VAULT is required'],
    ['a secret outside the contract', ['--context', 'ctx', '--only', 'taskoid/other'], VAULT, 1, 'no secret in the contract is named taskoid/other'],
    ['an unknown optional key', ['--context', 'ctx'], { ...VAULT, TASKOID_APP_ENV_OPTIONAL_KEYS: 'AWS_SECRET' }, 1, 'names an unknown key: AWS_SECRET'],
    ['a retired optional key', ['--context', 'ctx'], { ...VAULT, TASKOID_APP_ENV_OPTIONAL_KEYS: 'OAUTH_KEYS' }, 1, 'names an unknown key: OAUTH_KEYS'],
    ['a missing password manager CLI', ['--context', 'ctx'], { ...VAULT, TASKOID_SECRET_READER: 'no-such-reader' }, 1, 'the password manager CLI is missing'],
    ['a missing context', [], VAULT, 2, 'Usage: create-secrets.sh'],
  ])('refuses %s', (_name, args, extra, status, message) => {
    const result = run(script, args, extra);
    expect(result.status).toBe(status);
    expect(result.stderr).toContain(message);
    expect(calls().filter((line) => line.startsWith('kubectl'))).toEqual([]);
  });
});

describe('bootstrap-roles.sh', () => {
  const script = k8sScript('bootstrap-roles.sh');
  const PASSWORD = "pa'ss; DROP ROLE x";
  const hex = Buffer.from(PASSWORD).toString('hex');

  it('sends the role SQL and hex-encoded passwords on stdin only', () => {
    const result = run(script, ['--context', 'ctx'], { STUB_SECRET_BASE64: base64(PASSWORD) });
    expect(result.status, result.stderr).toBe(0);
    const sql = readFileSync(box.stdin, 'utf8');
    expect(sql.startsWith(readFileSync(k8sScript('database-roles.sql'), 'utf8'))).toBe(true);
    for (const role of ['taskoid_app', 'taskoid_migrator', 'taskoid_backup']) {
      expect(sql).toContain(`SELECT format('ALTER ROLE %I PASSWORD %L', '${role}', convert_from(decode('${hex}', 'hex'), 'UTF8'))\n\\gexec\n`);
    }
    expect(`${sql}${readFileSync(box.log, 'utf8')}${result.stdout}`).not.toContain(PASSWORD);
    expect(readFileSync(box.log, 'utf8')).not.toContain(hex);
    expect(calls().filter((line) => line.includes(' get secret ')).map((line) => line.split('jsonpath=')[1])).toEqual(['{.data.APP_ROLE_PASSWORD}', '{.data.MIGRATOR_ROLE_PASSWORD}', '{.data.BACKUP_ROLE_PASSWORD}']);
    expect(calls().at(-1)).toBe('kubectl --context ctx --namespace taskoid exec --stdin taskoid-postgres-0 --container postgres -- psql --no-psqlrc --quiet --username taskoid_admin --dbname taskoid --file -');
  });

  it('skips the passwords with --grants-only', () => {
    const result = run(script, ['--context', 'ctx', '--database', 'taskoid_rehearsal', '--grants-only']);
    expect(result.status, result.stderr).toBe(0);
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toContain('--dbname taskoid_rehearsal --file -');
    expect(readFileSync(box.stdin, 'utf8')).not.toContain('PASSWORD %L');
  });

  it.each([
    ['an unsafe database name', ['--context', 'ctx', '--database', 'taskoid;drop'], "refusing unsafe database name 'taskoid;drop'"],
    ['a Secret without the password key', ['--context', 'ctx'], 'the key APP_ROLE_PASSWORD of taskoid/taskoid-postgres is missing or empty'],
  ])('refuses %s before it touches the database', (_name, args, message) => {
    const result = run(script, args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(calls().filter((line) => line.includes(' exec '))).toEqual([]);
  });
});

describe('database-shell.sh', () => {
  const script = k8sScript('database-shell.sh');
  const POD = 'pod/taskoid-database-shell-x1';

  beforeEach(() => {
    stub('kubectl', [
      'case " $* " in',
      `  *" create "*) cat >"$STUB_STDIN.pod"; [ -z "\${STUB_CREATE_FAILS:-}" ] || exit 1; printf '%s\\n' '${POD}' ;;`,
      '  *" wait "*) exit "${STUB_WAIT_STATUS:-0}" ;;',
      '  *" exec "*) if [ ! -e "$STUB_STDIN.install" ] && [ -z "${STUB_EXEC_STATUS:-}" ]; then cat >"$STUB_STDIN.install"; else cat >"$STUB_STDIN"; fi; exit "${STUB_EXEC_STATUS:-0}" ;;',
      'esac',
    ].join('\n'));
  });

  it('feeds standard input to psql in a pinned throwaway pod and deletes the pod', () => {
    const result = spawnSync('sh', ['-c', `printf 'SELECT 1;' | "${script}" --context ctx`], { encoding: 'utf8', env: env() });

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(box.stdin, 'utf8')).toBe('SELECT 1;');
    const manifest = readFileSync(`${box.stdin}.pod`, 'utf8');
    expect(manifest).toMatch(/image: docker\.io\/library\/postgres@sha256:[0-9a-f]{64}\n/);
    expect(manifest).toContain('taskoid/db-client: "true"');
    expect(manifest).toContain('value: /database-auth/DATABASE_URL');
    const pod = z.object({ spec: z.object({
      securityContext: z.object({ fsGroup: z.number() }),
      containers: z.array(z.object({ volumeMounts: z.array(z.object({ name: z.string(), mountPath: z.string(), readOnly: z.boolean().optional() })) })),
      volumes: z.array(z.looseObject({ name: z.string() })),
    }) }).parse(yaml.parse(manifest));
    expect(pod.spec.securityContext.fsGroup).toBe(999);
    expect(pod.spec.containers[0]?.volumeMounts).toContainEqual({ name: 'database-auth', mountPath: '/database-auth', readOnly: true });
    expect(pod.spec.volumes).toContainEqual({ name: 'database-auth', secret: { secretName: 'taskoid-migrate-env', defaultMode: 288, items: [{ key: 'DATABASE_URL', path: 'DATABASE_URL' }] } });
    expect(readFileSync(`${box.stdin}.install`, 'utf8')).toBe(readFileSync(k8sScript('database-client.pl'), 'utf8'));
    expect(calls().filter((line) => line.includes(' exec '))[0]).toContain(`-- sh -c umask 077; cat > /tmp/taskoid-database-client.pl`);
    expect(manifest).not.toContain('secretKeyRef:');
    expect(calls().filter((line) => line.includes(' exec ')).at(-1)).toContain(`exec --stdin ${POD} --container client -- perl /tmp/taskoid-database-client.pl psql --no-psqlrc --set ON_ERROR_STOP=1`);
    expect(calls().at(-1)).toContain(`delete ${POD}`);
  });

  it('runs pg_restore with the same credential helper', () => {
    const result = spawnSync('sh', [script, '--context', 'ctx', '--restore'], { encoding: 'utf8', env: env(), input: 'PGDMP synthetic bytes' });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(`${box.stdin}.install`, 'utf8')).toBe(readFileSync(k8sScript('database-client.pl'), 'utf8'));
    expect(readFileSync(box.stdin, 'utf8')).toBe('PGDMP synthetic bytes');
    expect(calls().filter((line) => line.includes(' exec '))).toHaveLength(2);
    expect(calls().filter((line) => line.includes(' exec ')).at(-1)).toContain('perl /tmp/taskoid-database-client.pl pg_restore --no-owner --no-privileges --exit-on-error --single-transaction');
  });

  it('passes a command through and keeps its exit code', () => {
    const result = run(script, ['--context', 'ctx', '--', 'pg_isready', '--timeout=3'], { STUB_EXEC_STATUS: '7' });

    expect(result.status).toBe(7);
    expect(calls().filter((line) => line.includes(' exec '))).toHaveLength(1);
    expect(existsSync(`${box.stdin}.install`)).toBe(false);
    expect(calls().filter((line) => line.includes(' exec ')).at(-1)).toMatch(/-- pg_isready --timeout=3$/);
    expect(calls().at(-1)).toContain(`delete ${POD}`);
  });

  it('deletes a pod that does not start and runs nothing', () => {
    const result = run(script, ['--context', 'ctx'], { STUB_WAIT_STATUS: '1' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('did not start');
    expect(calls().some((line) => line.includes(' exec '))).toBe(false);
    expect(calls().at(-1)).toContain(`delete ${POD}`);
  });

  it('deletes nothing when no pod was created', () => {
    const result = run(script, ['--context', 'ctx'], { STUB_CREATE_FAILS: '1' });

    expect(result.status).toBe(1);
    expect(calls().some((line) => line.includes(' delete '))).toBe(false);
  });
});

describe('database-client.pl', () => {
  const helper = k8sScript('database-client.pl');
  const invoke = (uri: string, client = 'psql', timeout = 20_000): Outcome => {
    const source = join(box.root, 'connection');
    writeFileSync(source, uri, { mode: 0o600 });
    return run(helper, [client, '--quiet'], { DATABASE_URL_FILE: source, DATABASE_URL: 'inherited', PGPASSWORD: 'inherited' }, box.root, 'perl', timeout);
  };
  const clientDiagnostic = (result: Outcome): string => {
    const present = ['.args', '.env', '.pass', '.mode'].filter((suffix) => existsSync(`${box.stdin}${suffix}`));
    const files = `[stub files: ${present.length > 0 ? present.join(', ') : 'none'}]`;
    return result.stderr === '' ? files : `${result.stderr.trimEnd()}\n${files}`;
  };

  beforeEach(() => {
    const client = [
      'printf "%s\\n" "$@" >"$STUB_STDIN.args"',
      'env >"$STUB_STDIN.env"',
      '[ -z "${PGPASSFILE:-}" ] || { cat "$PGPASSFILE" >"$STUB_STDIN.pass"; ls -l "$PGPASSFILE" >"$STUB_STDIN.mode"; }',
      'exit "${STUB_CLIENT_STATUS:-0}"',
    ].join('\n');
    stub('psql', client);
    stub('pg_restore', client);
  });

  it.each(['psql', 'pg_restore'])('keeps credentials out of %s argv and environment with a private passfile', (client) => {
    const result = invoke('postgresql://migration:synthetic%3Apass%5Cword@database.test/taskoid?sslmode=verify-full', client);
    expect(result.status, clientDiagnostic(result)).toBe(0);
    expect(readFileSync(`${box.stdin}.args`, 'utf8')).toBe('--dbname\npostgresql://migration@database.test/taskoid?sslmode=verify-full\n--quiet\n');
    expect(readFileSync(`${box.stdin}.pass`, 'utf8')).toBe('*:*:*:*:synthetic\\:pass\\\\word\n');
    expect(readFileSync(`${box.stdin}.mode`, 'utf8')).toMatch(/^-rw-------/);
    const environment = readFileSync(`${box.stdin}.env`, 'utf8');
    expect(environment).not.toMatch(/^(DATABASE_URL|PGPASSWORD|PGDATABASE)=/m);
    expect(environment).not.toContain('synthetic');
  });

  it('supports a URI without a password', () => {
    const result = invoke('postgresql://migration@database.test/taskoid?sslmode=verify-full');
    expect(result.status, clientDiagnostic(result)).toBe(0);
    expect(existsSync(`${box.stdin}.pass`)).toBe(false);
  });

  it('reports signal, error code, elapsed time and existing stub file names on failure', async () => {
    stub('pg_restore', 'printf "%s\\n" "$@" >"$STUB_STDIN.args"\nexit 7');
    const failed = invoke('postgresql://migration:synthetic@database.test/taskoid?sslmode=verify-full', 'pg_restore');
    expect(failed.status).toBe(7);
    expect(failed.stderr).toBe('');
    expect(clientDiagnostic(failed)).toBe('[stub files: .args]');

    stub('pg_restore', `exec "${realSleep}" 5`);
    const timedOut = invoke('postgresql://migration:synthetic@database.test/taskoid?sslmode=verify-full', 'pg_restore', 150);
    expect(timedOut.status).toBeNull();
    expect(timedOut.stderr).toMatch(/\[process database-client\.pl signal=SIGTERM error=ETIMEDOUT elapsed=\d+ms\]\n$/);
    expect(clientDiagnostic(timedOut)).toContain('[stub files: ');
    expect(clientDiagnostic(timedOut)).not.toContain('synthetic');

    const grouped = await runInProcessGroup(join(box.bin, 'pg_restore'), [], {}, box.root, 'sh', '077', 150);
    expect(grouped.status).toBeNull();
    expect(grouped.stderr).toMatch(/\[process pg_restore signal=SIGTERM error=none elapsed=\d+ms\]\n$/);
  });

  it.each([
    'postgresql://migration:synthetic@database.test/taskoid?password=hidden',
    'postgresql://migration:synthetic@database.test/taskoid?%70assfile=hidden',
    'postgresql://migration:synthetic%0Ahidden@database.test/taskoid',
    'postgresql://migration:synthetic%00hidden@database.test/taskoid',
    'postgresql://migration:synthetic%xx@database.test/taskoid',
    'host=database.test password=synthetic',
  ])('refuses unsupported credentials without exposing them', (uri) => {
    const result = invoke(uri);
    expect(result.status, clientDiagnostic(result)).not.toBe(0);
    expect(`${result.stdout}${result.stderr}${readFileSync(box.log, 'utf8')}`).not.toContain('synthetic');
    expect(existsSync(`${box.stdin}.args`)).toBe(false);
  });
});

describe('first-account.sh', () => {
  const script = k8sScript('first-account.sh');
  const IMAGE = `ghcr.io/coderoadpl/taskoid@${DIGEST}`;
  const ACCOUNT_LOG = 'First account created\nTASKOID_TAILSCALE_OWNER_USER_ID=user-1\nTASKOID_TAILSCALE_WORKSPACE_ID=wsp_1\n';
  const ARGS = ['--context', 'example', '--email', 'owner@taskoid.example', '--name', 'Owner Example'];

  beforeEach(() => {
    stub('kubectl', [
      'case " $* " in',
      `  *" get job taskoid-migrate "*) printf '%s %s' "\${STUB_MIGRATED-1}" "\${STUB_IMAGE-${IMAGE}}" ;;`,
      '  *".status.conditions"*)',
      '    if [ -n "${STUB_GET_FAILS_ONCE:-}" ] && [ ! -e "$STUB_STDIN.failed" ]; then : >"$STUB_STDIN.failed"; exit 1; fi',
      '    printf \'%s\' "${STUB_OUTCOME-Complete}" ;;',
      '  *" create "*) cat >>"$STUB_STDIN"; exit "${STUB_CREATE_STATUS:-0}" ;;',
      `  *" logs "*) [ -z "\${STUB_LOGS_FAIL:-}" ] || exit 1; printf '%s' "\${STUB_ACCOUNT_LOG-${ACCOUNT_LOG}}" ;;`,
      'esac',
    ].join('\n'));
  });

  it('runs the script on the migrated image, prints its output and removes the Job', () => {
    const result = run(script, ARGS);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(ACCOUNT_LOG);
    expect(calls().filter((line) => line.includes('get job taskoid-migrate'))).toHaveLength(1);
    const manifest = readFileSync(box.stdin, 'utf8');
    expect(manifest).toContain(`image: "${IMAGE}"`);
    expect(manifest).toContain('server/adapters/db/first-account.js');
    expect(manifest).toContain('value: "owner@taskoid.example"');
    expect(manifest).toContain('value: "Owner Example"');
    expect(calls().at(-1)).toBe('kubectl --context example --namespace taskoid delete job taskoid-first-account');
    expect(calls().some((line) => line.includes('get secret'))).toBe(false);
  });

  it('passes the public host to the Job only when it is given', () => {
    const jobEnv = (args: string[], extra: Record<string, string> = {}): string => {
      writeFileSync(box.stdin, '');
      const result = run(script, args, extra);
      expect(result.status, result.stderr).toBe(0);
      const manifest = readFileSync(box.stdin, 'utf8');
      return manifest.slice(manifest.indexOf('          env:\n'), manifest.indexOf('            - name: DATABASE_URL\n'));
    };
    const owner = '          env:\n            - name: FIRST_ACCOUNT_EMAIL\n              value: "owner@taskoid.example"\n            - name: FIRST_ACCOUNT_NAME\n              value: "Owner Example"\n';

    expect(jobEnv(ARGS)).toBe(owner);
    expect(jobEnv([...ARGS, '--host', 'app.taskoid.example'], { STUB_ACCOUNT_LOG: `${ACCOUNT_LOG}host=app.taskoid.example\n` })).toBe(`${owner}            - name: FIRST_ACCOUNT_HOST\n              value: "app.taskoid.example"\n`);
  });

  it('confirms lowercased host= lines, keeps the Job when unconfirmed, rejects partial matches and names a custom namespace', () => {
    const matched = run(script, [...ARGS, '--host', 'App.Taskoid.Example'], { STUB_ACCOUNT_LOG: `${ACCOUNT_LOG}host=app.taskoid.example\n` });
    expect(matched.status, matched.stderr).toBe(0);
    expect(calls().at(-1)).toBe('kubectl --context example --namespace taskoid delete job taskoid-first-account');

    writeFileSync(box.log, '');
    const missing = run(script, [...ARGS, '--host', 'app.taskoid.example']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('attachment of app.taskoid.example is not confirmed');
    expect(missing.stderr).toContain('left in place');
    expect(missing.stderr).toContain('database-shell.sh --context example,');
    expect(missing.stderr).toContain('the same email and --host app.taskoid.example');
    expect(calls().some((line) => line.includes(' delete '))).toBe(false);

    writeFileSync(box.log, '');
    const substring = run(script, [...ARGS, '--namespace', 'taskoid-custom', '--host', 'app.taskoid.example'], {
      STUB_ACCOUNT_LOG: `${ACCOUNT_LOG}host=app.taskoid.example.other\n`,
    });
    expect(substring.status).toBe(1);
    expect(substring.stderr).toContain('taskoid-custom/taskoid-first-account');
    expect(substring.stderr).toContain('database-shell.sh --context example --namespace taskoid-custom,');
    expect(calls().some((line) => line.includes(' delete '))).toBe(false);
  });

  it.each([
    ['without --host', ARGS, 'run this again with the same email:'],
    ['with --host', [...ARGS, '--host', 'app.taskoid.example'], 'run this again with the same email and --host app.taskoid.example:'],
  ])('fails with the reason and removes the Job when the account is refused (%s)', (_label, args, advice) => {
    const result = run(script, args, { STUB_OUTCOME: 'FailureTarget Failed', STUB_ACCOUNT_LOG: 'First account refused: conflict' });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('First account refused: conflict\n');
    expect(result.stderr).toContain(advice);
    expect(calls().at(-1)).toContain('delete job taskoid-first-account');
  });

  it.each([
    ['the migrations have not run', { STUB_MIGRATED: '' }, ARGS, 'has not succeeded'],
    ['the image is not pinned', { STUB_IMAGE: 'ghcr.io/coderoadpl/taskoid:latest' }, ARGS, 'pinned by digest'],
    ['the name would break the manifest', {}, [...ARGS, '--name', 'Owner "Example'], 'not accepted'],
    ['Kubernetes would expand the name', {}, [...ARGS, '--name', '$(id)'], 'not accepted'],
    ['the host is a URL', {}, [...ARGS, '--host', 'https://app.taskoid.example'], 'bare host name'],
  ])('creates nothing when %s', (_name, extra, args, message) => {
    const result = run(script, args, extra);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(calls().some((line) => line.includes(' create '))).toBe(false);
  });

  it('stops when an earlier Job is still there', () => {
    const result = run(script, ARGS, { STUB_CREATE_STATUS: '1' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('if an earlier run left it behind');
    expect(calls().some((line) => line.includes(' delete '))).toBe(false);
  });

  it('keeps waiting when one status read fails', () => {
    const result = run(script, ARGS, { STUB_GET_FAILS_ONCE: '1' });

    expect(result.status, result.stderr).toBe(0);
    expect(calls().filter((line) => line.includes('.status.conditions'))).toHaveLength(2);
    expect(calls().at(-1)).toContain('delete job taskoid-first-account');
  });

  it.each([
    ['its log cannot be read', ARGS, { STUB_LOGS_FAIL: '1' }, 'its log could not be read'],
    ['its log cannot be read with --host', [...ARGS, '--host', 'app.taskoid.example'], { STUB_LOGS_FAIL: '1' }, 'run this again with the same email and --host app.taskoid.example'],
    ['a failed run leaves no readable log', ARGS, { STUB_LOGS_FAIL: '1', STUB_OUTCOME: 'Failed' }, 'its log could not be read'],
    ['its log is empty', ARGS, { STUB_ACCOUNT_LOG: '' }, 'is empty or lacks the ids'],
    ['a failed run leaves an empty log', ARGS, { STUB_ACCOUNT_LOG: '', STUB_OUTCOME: 'Failed' }, 'is empty or lacks the ids'],
    ['its log lacks the workspace id', ARGS, { STUB_ACCOUNT_LOG: 'TASKOID_TAILSCALE_OWNER_USER_ID=user-1\n' }, 'is empty or lacks the ids'],
    ['its log lacks the user id', ARGS, { STUB_ACCOUNT_LOG: 'TASKOID_TAILSCALE_WORKSPACE_ID=wsp_1\n' }, 'is empty or lacks the ids'],
    ['it does not finish in time', ARGS, { STUB_OUTCOME: '' }, 'did not finish in time'],
  ])('leaves the Job in place when %s', (_name, args, extra, message) => {
    stub('sleep', 'exit 0');
    const result = run(script, args, extra);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(calls().some((line) => line.includes(' delete '))).toBe(false);
  }, 30_000);

  it.each([['HUP', 129], ['INT', 130], ['TERM', 143]])('explains recovery after %s interrupts the wait', async (signal, code) => {
    stub('sleep', `kill -s ${signal} "$STUB_PGID" || exit 9; printf sent >"$STUB_STDIN.signal"`);
    const result = await runInProcessGroup(script, ARGS, { STUB_OUTCOME: '' }, box.root, 'sh');
    expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
    expect(result.status).not.toBe(0);
    expect(result.status).toBe(code);
    expect(result.stderr).toContain('Job taskoid/taskoid-first-account may still be in place');
    expect(result.stderr).toContain('delete it before running this again with the same email');
    expect(result.stderr).toContain('kubectl --context example --namespace taskoid logs job/taskoid-first-account');
    expect(result.stderr).toContain('kubectl --context example --namespace taskoid delete job taskoid-first-account');
    expect(calls().some((line) => line.includes(' delete '))).toBe(false);
  });

  it('includes --host in interruption recovery advice when --host was passed', async () => {
    stub('sleep', 'kill -s TERM "$STUB_PGID" || exit 9; printf sent >"$STUB_STDIN.signal"');
    const result = await runInProcessGroup(script, [...ARGS, '--host', 'app.taskoid.example'], { STUB_OUTCOME: '' }, box.root, 'sh');
    expect(readFileSync(`${box.stdin}.signal`, 'utf8')).toBe('sent');
    expect(result.status).toBe(143);
    expect(result.stderr).toContain('running this again with the same email and --host app.taskoid.example');
    expect(result.stderr).toContain('kubectl --context example --namespace taskoid delete job taskoid-first-account');
    expect(calls().some((line) => line.includes(' delete '))).toBe(false);
  });

  it('requires a context, a namespace, an email and a name', () => {
    expect(run(script, ['--context', 'example', '--name', 'Owner']).status).toBe(2);
    expect(run(script, [...ARGS, '--namespace', '']).status).toBe(2);
    expect(run(script, [...ARGS, '--host', '']).status).toBe(2);
    expect(calls()).toEqual([]);
  });
});

describe('password-link.sh', () => {
  const script = k8sScript('password-link.sh');
  const LINK = 'https://taskoid.example.test/reset-password#token=one-time';
  const ARGS = ['--context', 'ctx', '--email', 'owner@example.test'];

  beforeEach(() => {
    stub('kubectl', [
      'case " $* " in',
      '  *" get deployment taskoid-web "*) printf \'%s\' "${STUB_REPLICAS-1}" ;;',
      `  *" exec "*) echo 'Open this link' >&2; printf '%s\\n' '${LINK}'; exit "\${STUB_EXEC_STATUS:-0}" ;;`,
      'esac',
    ].join('\n'));
  });

  it('runs the command inside the running web pod, so the link reaches no pod log', () => {
    const result = run(script, ARGS);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(`${LINK}\n`);
    expect(calls().at(-1)).toBe('kubectl --context ctx --namespace taskoid exec deployment/taskoid-web --container app -- node server/adapters/db/password-link.js owner@example.test');
    expect(calls().filter((line) => / (create|apply|logs) /.test(line))).toEqual([]);
    expect(readFileSync(box.log, 'utf8')).not.toContain('token');
  });

  it('keeps the exit code of a refusal', () => {
    expect(run(script, ARGS, { STUB_EXEC_STATUS: '1' }).status).toBe(1);
  });

  it.each(['', '0'])('refuses while no pod is ready (%j)', (replicas) => {
    const result = run(script, ARGS, { STUB_REPLICAS: replicas });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('has no ready pod');
    expect(calls().some((line) => line.includes(' exec '))).toBe(false);
  });

  it.each([[['--context', 'ctx']], [['--email', 'owner@example.test']], [[...ARGS, '--password', 'x']]])('refuses %j', (args) => {
    expect(run(script, args).status).toBe(2);
    expect(calls()).toEqual([]);
  });
});

describe('restore.sh', () => {
  const dump = `/dumps/${ARTIFACT}`;
  let script: string;

  beforeEach(() => {
    const tree = join(box.root, 'tree');
    mkdirSync(join(tree, 'ops/k8s/scripts'), { recursive: true });
    mkdirSync(join(tree, 'ops/backup'));
    script = join(tree, 'ops/k8s/scripts/restore.sh');
    cpSync(k8sScript('restore.sh'), script);
    writeFileSync(join(tree, 'ops/backup/table-counts.sql'), 'SELECT 1;\n');
    writeFileSync(join(tree, 'ops/backup/restore.sh'), 'cat "$PGPASSFILE" >"$STUB_PGPASS"\nprintf \'inner-restore %s %s %s %s %s\\n\' "$RESTORE_MODE" "$RESTORE_DATABASE" "$PGHOST:$PGPORT" "$PGUSER" "$1" >>"$STUB_LOG"\n');
    stub('kubectl', [
      'case " $* " in',
      '  *" get kustomizations."*) printf \'%s\' "${STUB_FLUX_STATE:-true False }"; exit 0 ;;',
      '  *" get cronjob "*) printf true; exit 0 ;;',
      '  *" get jobs "* | *" get pods "*) exit 0 ;;',
      'esac',
      KUBECTL_STUB,
    ].join('\n'));
    for (const tool of ['psql', 'pg_restore', 'pg_isready']) stub(tool, 'exit 0');
  });

  const restoreEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
    PASSPHRASE_FILE: join(box.root, 'passphrase'),
    RESTORE_CONFIRM: 'taskoid_rehearsal',
    STUB_SECRET_BASE64: base64('pa:ss\\word'),
    STUB_PGPASS: join(box.root, 'pgpass.seen'),
    ...extra,
  });

  it('restores into the scratch database through a port-forward and cleans up', () => {
    const result = run(script, ['--context', 'ctx', '--dump', dump], restoreEnv());
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(box.root, 'pgpass.seen'), 'utf8')).toBe('127.0.0.1:46355:*:taskoid_admin:pa\\:ss\\\\word\n');
    expect(calls()).toContain(`inner-restore direct taskoid_rehearsal 127.0.0.1:46355 taskoid_admin ${dump}`);
    expect(calls()).toContain('kubectl --context ctx --namespace taskoid port-forward pod/taskoid-postgres-0 46355:5432');
    expect(calls().some((line) => line.startsWith('psql --dbname taskoid_rehearsal ') && line.endsWith('table-counts.sql'))).toBe(true);
    expect(readFileSync(box.log, 'utf8')).not.toContain('pa:ss');
    expect(result.stdout).toMatch(/restored into taskoid\/taskoid_rehearsal in \d+ s \(NFR-9 limit: 1800 s\)/);
    expect(readdirSync(box.root).filter((name) => name.startsWith('taskoid-k8s-restore.'))).toEqual([]);
  });

  it.each([
    ['a confirmation that names another database', { RESTORE_CONFIRM: 'taskoid' }, ['--context', 'ctx', '--dump', dump], "RESTORE_CONFIRM must equal the target database name 'taskoid_rehearsal'"],
    ['a missing passphrase file setting', { PASSPHRASE_FILE: '' }, ['--context', 'ctx', '--dump', dump], 'PASSPHRASE_FILE is required'],
    ['the live database while the web workload still runs', { RESTORE_CONFIRM: 'taskoid', STUB_REPLICAS: '1' }, ['--context', 'ctx', '--dump', dump, '--database', 'taskoid'], 'scale taskoid-web to zero'],
    ['a Secret without the admin password', { STUB_SECRET_BASE64: '' }, ['--context', 'ctx', '--dump', dump], 'cannot read POSTGRES_PASSWORD'],
  ])('refuses %s', (_name, extra, args, message) => {
    const result = run(script, args, restoreEnv(extra));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(calls().filter((line) => line.startsWith('inner-restore') || line.includes('port-forward'))).toEqual([]);
  });

  it.each([
    ['Flux is running', { STUB_SUSPENDED: 'false' }, 'suspend taskoid-app'],
    ['a Job waiting to start or retry', { STUB_ACTIVE_JOBS: 'backup|0||' }, 'not terminal'],
    ['Flux is reconciling', { STUB_FLUX_STATE: 'true True Progressing' }, 'suspend taskoid-app'],
    ['old pods still run', { STUB_STATUS_REPLICAS: '1' }, 'still has running replicas'],
    ['backup scheduling is enabled', { STUB_CRON_SUSPENDED: 'false' }, 'suspend CronJob'],
    ['a backup Job is still active', { STUB_ACTIVE_JOBS: 'backup|1||' }, 'active Jobs'],
    ['a terminating database client remains', { STUB_CLIENT_PODS: 'terminating-web' }, 'database client pods'],
  ])('refuses live restore when %s (F-02)', { timeout: 20_000 }, (_name, extra, message) => {
    stub('kubectl', [
      'case " $* " in',
      '  *" get kustomizations."*) printf \'%s\' "${STUB_FLUX_STATE:-${STUB_SUSPENDED:-true} False }"; exit 0 ;;',
      '  *" get cronjob "*) printf \'%s\' "${STUB_CRON_SUSPENDED:-true}"; exit 0 ;;',
      '  *" get jobs "*) printf \'%s\' "${STUB_ACTIVE_JOBS:-}"; exit 0 ;;',
      '  *" get pods "*) printf \'%s\' "${STUB_CLIENT_PODS:-}"; exit 0 ;;',
      '  *".status.replicas"*) printf \'%s\' "${STUB_STATUS_REPLICAS:-0}"; exit 0 ;;',
      'esac',
      KUBECTL_STUB,
    ].join('\n'));
    const result = run(script, ['--context', 'ctx', '--dump', dump, '--database', 'taskoid'], restoreEnv({ RESTORE_CONFIRM: 'taskoid', STUB_REPLICAS: '0', ...extra }));
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(message);
    expect(calls().some((line) => line.startsWith('inner-restore') || line.includes('get secret') || line.includes('port-forward'))).toBe(false);
  });

  it('accepts a suspended Flux retry state without an in-flight reconcile', () => {
    const result = run(script, ['--context', 'ctx', '--dump', dump, '--database', 'taskoid'], restoreEnv({ RESTORE_CONFIRM: 'taskoid', STUB_REPLICAS: '0', STUB_FLUX_STATE: 'true True ProgressingWithRetry' }));
    expect(result.status, result.stderr).toBe(0);
  });

  it('supports an explicit directly applied rehearsal stack without Flux', () => {
    const result = run(script, ['--context', 'ctx', '--dump', dump, '--database', 'taskoid', '--namespace', 'taskoid-rehearsal', '--without-flux'], restoreEnv({ RESTORE_CONFIRM: 'taskoid', STUB_REPLICAS: '0' }));
    expect(result.status, result.stderr).toBe(0);
    expect(calls().some((line) => line.includes('get kustomizations.'))).toBe(false);
    expect(calls().some((line) => line.includes('get cronjob'))).toBe(true);
  });

  it('refuses bypassing Flux for the production namespace', () => {
    const result = run(script, ['--context', 'ctx', '--dump', dump, '--database', 'taskoid', '--without-flux'], restoreEnv({ RESTORE_CONFIRM: 'taskoid' }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('restricted to taskoid-rehearsal');
    expect(calls()).toEqual([]);
  });

  it('refuses a failed second-pass Job read before restoring', () => {
    stub('kubectl', [
      'case " $* " in',
      '  *" get kustomizations."*) printf \'true False \'; exit 0 ;;',
      '  *" get cronjob "*) printf true; exit 0 ;;',
      '  *" get jobs "*) [ ! -e "$STUB_STDIN.jobs" ] || exit 9; : >"$STUB_STDIN.jobs"; exit 0 ;;',
      '  *" get pods "*) exit 0 ;;',
      'esac',
      KUBECTL_STUB,
    ].join('\n'));
    const result = run(script, ['--context', 'ctx', '--dump', dump, '--database', 'taskoid'], restoreEnv({ RESTORE_CONFIRM: 'taskoid', STUB_REPLICAS: '0' }));
    expect(result.status).toBe(9);
    expect(calls().some((line) => line.startsWith('inner-restore'))).toBe(false);
  });

  it('restores into the live database once both workloads are at zero', () => {
    const result = run(script, ['--context', 'ctx', '--dump', dump, '--database', 'taskoid'], restoreEnv({ RESTORE_CONFIRM: 'taskoid', STUB_REPLICAS: '0' }));
    expect(result.status, result.stderr).toBe(0);
    expect(calls().filter((line) => line.includes(' get deployment ') && line.includes('.spec.replicas')).map((line) => line.split(' ')[7])).toEqual(['taskoid-web', 'taskoid-tailnet', 'taskoid-web', 'taskoid-tailnet']);
    expect(result.stdout).toContain('run bootstrap-roles.sh --grants-only');
  });
});

describe('generate-throwaway-secrets.sh', () => {
  const script = join(repoRoot, 'ops/k8s/overlays/test-1/generate-throwaway-secrets.sh');

  it('creates random rehearsal Secrets from stdin', () => {
    const result = run(script, [], { KUBECONFIG: join(box.root, 'kubeconfig') });
    expect(result.status, result.stderr).toBe(0);
    const secrets = appliedSecrets();
    expect(secrets.map((secret) => `${secret.metadata.namespace}/${secret.metadata.name}`)).toEqual([
      'taskoid-rehearsal/taskoid-postgres', 'taskoid-rehearsal/taskoid-app-env', 'taskoid-rehearsal/taskoid-migrate-env',
      'taskoid-rehearsal/taskoid-backup-secrets', 'taskoid-rehearsal-drill/taskoid-drill-secrets',
    ]);
    const [postgres, app, , backup, drill] = secrets;
    const appPassword = decoded(postgres, 'APP_ROLE_PASSWORD');
    expect(appPassword).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(Object.values(postgres?.data ?? {})).size).toBe(4);
    expect(decoded(app, 'DATABASE_URL')).toBe(`postgres://taskoid_app:${appPassword}@taskoid-postgres.taskoid-rehearsal.svc.cluster.local:5432/taskoid`);
    expect(decoded(backup, 'PGPASSWORD')).toBe(decoded(postgres, 'BACKUP_ROLE_PASSWORD'));
    expect(decoded(drill, 'backup-passphrase')).toBe(decoded(backup, 'backup-passphrase'));
    expect(new Set(calls())).toEqual(new Set(['kubectl apply --server-side --field-manager taskoid-throwaway-secrets -f -']));
    expect(result.stdout).not.toContain(appPassword);
  });

  it.each([
    ['no explicit kubeconfig', [], {}, 'set KUBECONFIG explicitly'],
    ['a namespace outside the rehearsal', ['--namespace', 'taskoid'], { KUBECONFIG: '/nonexistent' }, 'only taskoid-rehearsal* is allowed'],
  ])('refuses %s', (_name, args, extra, message) => {
    const result = run(script, args, extra);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(calls()).toEqual([]);
  });
});

describe('backup hand-off between the dump and the uploader', () => {
  let scripts: string;
  let handoff: string;

  beforeEach(() => {
    scripts = join(box.root, 'scripts');
    handoff = join(box.root, 'work');
    mkdirSync(scripts);
    mkdirSync(handoff);
    for (const name of ['run-backup.sh', 'upload.sh']) cpSync(join(repoRoot, 'ops/k8s/base/data/scripts', name), join(scripts, name));
    writeFileSync(join(scripts, 'backup.sh'), `printf 'counts-sql=%s\\n' "$BACKUP_TABLE_COUNTS_SQL" >>"$STUB_LOG"\n[ -z "\${STUB_BACKUP_FAIL:-}" ] || exit 3\nprintf '/backups/%s\\n' '${ARTIFACT}'\n`);
    stub('rclone', '[ -z "${STUB_RCLONE_FAIL:-}" ] || exit 5');
  });

  const handoffEnv = (extra: Record<string, string> = {}): Record<string, string> =>
    ({ BACKUP_HANDOFF_DIR: handoff, BACKUP_DIR: '/backups', S3_BUCKET: 'bucket', S3_PREFIX: 'taskoid/prod/', ...extra });

  it('uploads source counts and the checksum before the dump, without overwriting, and both sides finish', async () => {
    const backup = spawn('sh', [join(scripts, 'run-backup.sh')], { env: env(handoffEnv()), stdio: 'ignore' });
    const finished = once(backup, 'exit');
    const upload = run(join(scripts, 'upload.sh'), [], handoffEnv());
    expect(upload.status, upload.stderr).toBe(0);
    expect(await finished).toEqual([0, null]);
    expect(calls()).toContain(`counts-sql=${scripts}/table-counts.sql`);
    expect(calls().filter((line) => line.startsWith('rclone'))).toEqual([
      `rclone copyto /backups/${ARTIFACT}.counts offsite:bucket/taskoid/prod/${ARTIFACT}.counts --immutable --s3-no-check-bucket --transfers 1`,
      `rclone copyto /backups/${ARTIFACT}.sha256 offsite:bucket/taskoid/prod/${ARTIFACT}.sha256 --immutable --s3-no-check-bucket --transfers 1`,
      `rclone copyto /backups/${ARTIFACT} offsite:bucket/taskoid/prod/${ARTIFACT} --immutable --s3-no-check-bucket --transfers 1`,
    ]);
    expect(readdirSync(handoff).sort()).toEqual(['artifact', 'ready', 'uploaded']);
  });

  it('fails both containers when the dump fails', () => {
    expect(run(join(scripts, 'run-backup.sh'), [], handoffEnv({ STUB_BACKUP_FAIL: '1' })).status).toBe(1);
    expect(run(join(scripts, 'upload.sh'), [], handoffEnv()).status).toBe(1);
    expect(readdirSync(handoff).sort()).toEqual(['backup-failed', 'upload-failed']);
    expect(calls().filter((line) => line.startsWith('rclone'))).toEqual([]);
  });

  it('fails both containers when the upload fails', () => {
    writeFileSync(join(handoff, 'artifact'), `${ARTIFACT}\n`);
    writeFileSync(join(handoff, 'ready'), '');
    expect(run(join(scripts, 'upload.sh'), [], handoffEnv({ STUB_RCLONE_FAIL: '1' })).status).toBe(5);
    expect(run(join(scripts, 'run-backup.sh'), [], handoffEnv()).status).toBe(1);
    expect(readdirSync(handoff).sort()).toEqual(['artifact', 'ready', 'upload-failed']);
  });
});

describe('restore drill steps', () => {
  const drillScript = (name: string): string => join(repoRoot, 'ops/k8s/base/drill/scripts', name);
  let restoreDir: string;
  let scripts: string;

  beforeEach(() => {
    restoreDir = join(box.root, 'restore');
    scripts = join(box.root, 'drill');
    mkdirSync(restoreDir);
    mkdirSync(scripts);
    cpSync(drillScript('verify-restore.sh'), join(scripts, 'verify-restore.sh'));
    writeFileSync(join(scripts, 'restore.sh'), 'printf \'inner-restore %s\\n\' "$1" >>"$STUB_LOG"\n');
    stub('rclone', [
      'case "$*" in *.counts*)',
      '  [ -z "${STUB_METADATA_FAIL:-}" ] || exit 5',
      '  if [ "$1" = lsf ]; then printf \'%s\' "${STUB_METADATA_LISTING:-}"; fi ;;',
      '*) if [ "$1" = lsf ]; then printf \'%s\' "${STUB_LISTING:-}"; fi ;;',
      'esac',
    ].join('\n'));
    stub('psql', 'case "$*" in *table-counts.sql) printf \'%s\\n\' "$STUB_COUNTS" ;; *owner.sql) printf \'%s\\n\' "$STUB_OWNER_STATUS" ;; *freshness.sql) printf \'%s\\n\' "$STUB_VERDICT" ;; esac');
  });

  const COUNTS = 'public.tasks 3\npublic.audit_events 29\npublic.labels 0\npublic.members 0';
  const verifyEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
    DRILL_RESTORE_DIR: restoreDir,
    RESTORE_DATABASE: 'taskoid_drill',
    DRILL_CORE_TABLES: 'tasks audit_events',
    DRILL_PRESENT_TABLES: 'members',
    STUB_COUNTS: COUNTS,
    STUB_VERDICT: 'dump-fresh audit-fresh',
    STUB_OWNER_STATUS: 'owner-usable',
    ...extra,
  });

  it('fetches the newest off-site dump with its checksum', () => {
    const older = 'taskoid-20261218T030000Z-ffffff.dump.gpg';
    const result = run(drillScript('fetch.sh'), [], { DRILL_RESTORE_DIR: restoreDir, S3_BUCKET: 'bucket', S3_PREFIX: 'taskoid/prod', STUB_LISTING: `${ARTIFACT}\n${older}\n` });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(restoreDir, 'artifact'), 'utf8')).toBe(`${ARTIFACT}\n`);
    expect(calls()).toEqual([
      'rclone lsf offsite:bucket/taskoid/prod --files-only --include /taskoid-*.dump.gpg',
      `rclone copyto offsite:bucket/taskoid/prod/${ARTIFACT} ${restoreDir}/${ARTIFACT} --transfers 1`,
      `rclone copyto offsite:bucket/taskoid/prod/${ARTIFACT}.sha256 ${restoreDir}/${ARTIFACT}.sha256 --transfers 1`,
      `rclone lsf offsite:bucket/taskoid/prod --files-only --include /${ARTIFACT}.counts`,
    ]);
  });

  it('fetches the source expectation when listed next to the selected dump', () => {
    const result = run(drillScript('fetch.sh'), [], {
      DRILL_RESTORE_DIR: restoreDir, S3_BUCKET: 'bucket', STUB_LISTING: `${ARTIFACT}\n`, STUB_METADATA_LISTING: `${ARTIFACT}.counts\n`,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(calls().at(-1)).toBe(`rclone copyto offsite:bucket/${ARTIFACT}.counts ${restoreDir}/${ARTIFACT}.counts --transfers 1`);
  });

  it('fails rather than treating a metadata lookup failure as a legacy backup', () => {
    const result = run(drillScript('fetch.sh'), [], {
      DRILL_RESTORE_DIR: restoreDir, S3_BUCKET: 'bucket', STUB_LISTING: `${ARTIFACT}\n`, STUB_METADATA_FAIL: '1',
    });
    expect(result.status).toBe(5);
    expect(existsSync(join(restoreDir, 'artifact'))).toBe(false);
  });

  it('fails rather than ignoring an existing expectation that cannot be downloaded', () => {
    stub('rclone', [
      `if [ "$1" = lsf ]; then case "$*" in *.counts*) printf '%s\\n' '${ARTIFACT}.counts' ;; *) printf '%s\\n' '${ARTIFACT}' ;; esac`,
      'else case "$*" in *.counts*) exit 5 ;; esac; fi',
    ].join('\n'));
    const result = run(drillScript('fetch.sh'), [], { DRILL_RESTORE_DIR: restoreDir, S3_BUCKET: 'bucket' });
    expect(result.status).toBe(5);
    expect(existsSync(join(restoreDir, 'artifact'))).toBe(false);
  });

  it('fails the fetch when the off-site prefix holds no dump', () => {
    const result = run(drillScript('fetch.sh'), [], { DRILL_RESTORE_DIR: restoreDir, S3_BUCKET: 'bucket' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('holds no taskoid-*.dump.gpg object');
    expect(existsSync(join(restoreDir, 'artifact'))).toBe(false);
  });

  it('accepts a fresh Sunday dump after an idle Saturday (F-01)', () => {
    writeFileSync(join(restoreDir, 'artifact'), `${ARTIFACT}\n`);
    // A Saturday last write and a Sunday dump yield audit-stale even when
    // the dump contains every write. Inactivity cannot establish data loss.
    const result = run(join(scripts, 'verify-restore.sh'), [], verifyEnv({ STUB_VERDICT: 'dump-fresh audit-stale' }));
    expect(result.status, result.stderr).toBe(0);
  });

  it('passes a restored dump with populated core tables, no members and fresh data', () => {
    writeFileSync(join(restoreDir, 'artifact'), `${ARTIFACT}\n`);
    const result = run(join(scripts, 'verify-restore.sh'), [], verifyEnv({ DRILL_AUDIT_WINDOW_SECONDS: '900' }));
    expect(result.status, result.stderr).toBe(0);
    expect(calls()[0]).toBe(`inner-restore ${restoreDir}/${ARTIFACT}`);
    const freshness = calls().find((line) => line.endsWith('freshness.sql')) ?? '';
    expect(freshness).toContain('--set dump_stamp=20261219T030000 --set max_dump_age_seconds=7200 --set audit_window_seconds=900');
    expect(result.stdout).toContain('passed the row and freshness checks');
    expect(result.stdout).toContain('no source row-count expectation for this legacy backup');
    expect(calls().some((call) => call.endsWith('owner.sql'))).toBe(true);
    expect(result.stdout).toContain('every restored workspace has a usable owner');
  });

  it.each(['owner-unusable', ''])('rejects a restored instance without a usable owner (%s)', (owner) => {
    writeFileSync(join(restoreDir, 'artifact'), `${ARTIFACT}\n`);
    const result = run(join(scripts, 'verify-restore.sh'), [], verifyEnv({ STUB_OWNER_STATUS: owner }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('a restored workspace has no usable owner');
    expect(calls().some((call) => call.endsWith('freshness.sql'))).toBe(false);
  });

  it.each([0, 2])('passes when all counts match the source snapshot, including %s members', (members) => {
    const source = COUNTS.replace('public.members 0', `public.members ${members}`);
    writeFileSync(join(restoreDir, 'artifact'), `${ARTIFACT}\n`);
    writeFileSync(join(restoreDir, `${ARTIFACT}.counts`), `${source}\n`);
    const result = run(join(scripts, 'verify-restore.sh'), [], verifyEnv({ STUB_COUNTS: source.split('\n').reverse().join('\n') }));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('row counts match the source snapshot');
    expect(result.stdout).not.toContain('legacy backup');
  });

  it.each([
    ['all members lost', COUNTS.replace('public.members 0', 'public.members 2'), COUNTS],
    ['some task rows lost', COUNTS.replace('public.tasks 3', 'public.tasks 4'), COUNTS],
    ['an expected empty table missing', `${COUNTS}\npublic.projects 0`, COUNTS],
    ['an unexpected table', COUNTS, `${COUNTS}\npublic.projects 0`],
    ['empty metadata', '', COUNTS],
    ['malformed metadata', 'row content must not be logged', COUNTS],
    ['duplicate metadata entries', `${COUNTS}\npublic.members 0`, COUNTS],
    ['a nonnumeric source count', COUNTS.replace('public.members 0', 'public.members nope'), COUNTS],
  ])('fails the source expectation check on %s', (_name, expected, actual) => {
    writeFileSync(join(restoreDir, 'artifact'), `${ARTIFACT}\n`);
    writeFileSync(join(restoreDir, `${ARTIFACT}.counts`), expected);
    const result = run(join(scripts, 'verify-restore.sh'), [], verifyEnv({ STUB_COUNTS: actual }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('row counts differ from the source expectation');
    expect(`${result.stdout}${result.stderr}`).not.toContain('row content must not be logged');
    expect(calls().some((call) => call.endsWith('freshness.sql'))).toBe(false);
  });

  it.each([
    ['a missing core table', { DRILL_CORE_TABLES: 'tasks projects' }, 'the table projects is missing'],
    ['a missing members table', { STUB_COUNTS: COUNTS.replace('\npublic.members 0', '') }, 'the table members is missing'],
    ['an empty core table', { DRILL_CORE_TABLES: 'tasks labels' }, 'the core table labels is empty'],
    ['a stale off-site dump', { STUB_VERDICT: 'dump-stale audit-fresh' }, 'is older than 7200s'],
    ['no verdict at all', { STUB_VERDICT: '' }, 'unexpected freshness verdict'],
  ])('fails the drill on %s', (_name, extra, message) => {
    writeFileSync(join(restoreDir, 'artifact'), `${ARTIFACT}\n`);
    const result = run(join(scripts, 'verify-restore.sh'), [], verifyEnv(extra));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });

  it('fails the drill before restoring when the artifact name carries no dump time', () => {
    writeFileSync(join(restoreDir, 'artifact'), 'taskoid-latest.dump.gpg\n');
    const result = run(join(scripts, 'verify-restore.sh'), [], verifyEnv());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cannot read the dump time');
    expect(calls()).toEqual([]);
  });

  it('boots the release with a throwaway auth secret and waits for readiness', () => {
    const seen = join(box.root, 'node.env');
    stub('node', [
      'if [ "$1" = -e ]; then',
      '  waited=0',
      `  until [ -e "${seen}" ]; do`,
      '    [ "$waited" -lt 60 ] || exit 1',
      '    waited=$((waited + 1))',
      `    "${realSleep}" 0.05`,
      '  done',
      '  exit "${STUB_READY_STATUS:-0}"',
      'fi',
      `printf '%s %s\\n' "\${#BETTER_AUTH_SECRET}" "$1" >"${seen}.tmp"`,
      `mv "${seen}.tmp" "${seen}"`,
      `exec "${realSleep}" 30`,
    ].join('\n'));
    const ready = run(drillScript('app-check.sh'), [], { PORT: '29417' });
    expect(ready.status, ready.stderr).toBe(0);
    expect(ready.stdout).toContain('reported ready');
    expect(readFileSync(seen, 'utf8')).toBe('96 server/app/entry.node.js\n');
    expect(calls().find((line) => line.startsWith('node -e')) ?? '').toContain('http://127.0.0.1:29417/api/health/ready');

    const never = run(drillScript('app-check.sh'), [], { STUB_READY_STATUS: '1', DRILL_READY_ATTEMPTS: '2' });
    expect(never.status).toBe(1);
    expect(never.stderr).toContain('did not report ready');
    expect(calls().filter((line) => line.startsWith('node -e'))).toHaveLength(3);
  });
});
