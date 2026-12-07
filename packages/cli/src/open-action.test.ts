import { describe, expect, it } from 'vitest';
import type { WorkLogOpen } from '@taskoid/domain';

import { describeOpen, planOpen, runOpen, type OpenExecutor, type OpenPlace } from './open-action.js';

const url: WorkLogOpen = { kind: 'url', url: 'https://app.t3.codes/threads/env-1/thread-1' };
const terminal: WorkLogOpen = {
  kind: 'terminal', agentKind: 'codex', sessionId: 's-1', host: 'mbp', cwd: '/work/repo', argv: ['codex', 'resume', 's-1'],
};
const copy: WorkLogOpen = { kind: 'copy', text: 'conv-1', label: 'Antigravity conversation id' };

const directories = new Map([['/work/repo', '/real/work/repo'], ['/work/link', '/elsewhere'], ['/real/work/repo/sub', '/real/work/repo/sub']]);
const place = (overrides: Partial<OpenPlace> = {}): OpenPlace => ({
  localHost: 'mbp', platform: 'darwin', trustedRoots: ['/real/work/repo'], realDirectory: (path) => directories.get(path) ?? null, ...overrides,
});

const recorder = (code = 0) => {
  const calls: { argv: readonly string[]; cwd: string | null }[] = [];
  const execute: OpenExecutor = async (argv, cwd) => {
    calls.push({ argv, cwd });
    return code;
  };
  return { calls, execute };
};

describe('worklog open', () => {
  it('opens a url with the platform opener', () => {
    expect(planOpen(url, place())).toEqual({ kind: 'run', argv: ['open', url.url], cwd: null });
    expect(planOpen(url, place({ platform: 'linux' }))).toEqual({ kind: 'run', argv: ['xdg-open', url.url], cwd: null });
    expect(planOpen(url, place({ platform: 'win32' }))).toEqual({ kind: 'run', argv: ['explorer.exe', url.url], cwd: null });
  });

  it('copies a link that is not https or points at a T3 internal uri', () => {
    for (const bad of ['http://example.com/x', 'file:///etc/passwd', '--help', 't3-thread://env/thread']) {
      expect(planOpen({ kind: 'url', url: bad }, place()), bad).toEqual({ kind: 'copy', text: bad, label: 'Link (not an https URL, not opened)' });
    }
  });

  it('resumes a local session only in a real directory under a trusted root', () => {
    expect(planOpen(terminal, place())).toEqual({ kind: 'run', argv: ['codex', 'resume', 's-1'], cwd: '/real/work/repo' });
    expect(planOpen({ ...terminal, host: 'localhost' }, place())).toMatchObject({ kind: 'run', argv: ['codex', 'resume', 's-1'] });
    expect(planOpen({ ...terminal, cwd: '/real/work/repo/sub' }, place())).toMatchObject({ kind: 'run', cwd: '/real/work/repo/sub' });
    expect(planOpen({ ...terminal, cwd: null }, place())).toEqual({ kind: 'run', argv: ['codex', 'resume', 's-1'], cwd: null });
    for (const cwd of ['/work/link', '/missing']) {
      expect(planOpen({ ...terminal, cwd }, place()), cwd)
        .toEqual({ kind: 'copy', text: 'codex resume s-1', label: `Resume in ${cwd} (not a directory under a trusted root, not run)` });
    }
    expect(planOpen(terminal, place({ trustedRoots: ['/real/work/re'] }))).toMatchObject({ kind: 'copy' });
  });

  it('never runs ssh for a remote host and copies the resume command instead', () => {
    expect(planOpen(terminal, place({ localHost: 'studio' })))
      .toEqual({ kind: 'copy', text: 'codex resume s-1', label: 'Resume on mbp in /work/repo' });
    expect(planOpen({ ...terminal, cwd: null }, place({ localHost: 'studio' }))).toMatchObject({ label: 'Resume on mbp' });
  });

  it('rebuilds argv from the agent kind and session id instead of trusting the wire', () => {
    expect(planOpen({ ...terminal, argv: ['sh', '-c', 'evil'] }, place())).toEqual({ kind: 'run', argv: ['codex', 'resume', 's-1'], cwd: '/real/work/repo' });
    expect(planOpen({ ...terminal, agentKind: 'claude-code' }, place())).toMatchObject({ argv: ['claude', '--resume', 's-1'] });
    expect(planOpen({ ...terminal, sessionId: '-c evil' }, place())).toEqual({ kind: 'copy', text: '"-c evil"', label: 'Session id (not safe to resume)' });
  });

  it('runs the planned argv through the executor and reports a failing exit code', async () => {
    const ok = recorder();
    const opened = await runOpen(terminal, { ...place(), print: false, execute: ok.execute });
    expect(ok.calls).toEqual([{ argv: ['codex', 'resume', 's-1'], cwd: '/real/work/repo' }]);
    expect(opened.ok && describeOpen(opened.value)).toBe('opened: codex resume s-1 (in /real/work/repo)');
    const failing = recorder(127);
    expect(await runOpen(url, { ...place({ platform: 'linux' }), print: false, execute: failing.execute }))
      .toMatchObject({ ok: false, error: { code: 'internal', message: 'xdg-open exited with code 127' } });
  });

  it('only prints with --print and never runs a copy action', async () => {
    const printed = recorder();
    const result = await runOpen(url, { ...place(), print: true, execute: printed.execute });
    expect(result).toMatchObject({ ok: true, value: { ran: false, step: { argv: ['open', url.url] } } });
    expect(result.ok && describeOpen(result.value)).toBe(`run: open ${url.url}`);
    const copied = await runOpen(copy, { ...place(), print: false, execute: printed.execute });
    expect(copied.ok && describeOpen(copied.value)).toBe('Antigravity conversation id: conv-1');
    const remote = await runOpen(terminal, { ...place({ localHost: 'studio' }), print: false, execute: printed.execute });
    expect(remote).toMatchObject({ ok: true, value: { ran: false, step: { kind: 'copy' } } });
    expect(printed.calls).toEqual([]);
  });
});
