import { describe, expect, it } from 'vitest';
import type { WorkLogOpen } from '@taskoid/domain';

import { describeOpen, planOpen, runOpen, type OpenExecutor } from './open-action.js';

const url: WorkLogOpen = { kind: 'url', url: 'https://app.t3.codes/threads/env-1/thread-1' };
const terminal: WorkLogOpen = {
  kind: 'terminal', host: 'mbp', cwd: '/work/repo', argv: ['codex', 'resume', 's-1'], remoteArgv: ['ssh', '-t', 'mbp', 'codex', 'resume', 's-1'],
};
const copy: WorkLogOpen = { kind: 'copy', text: 'conv-1', label: 'Antigravity conversation id' };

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
    expect(planOpen(url, 'mbp', 'darwin')).toEqual({ kind: 'run', argv: ['open', url.url], cwd: null });
    expect(planOpen(url, 'mbp', 'linux')).toEqual({ kind: 'run', argv: ['xdg-open', url.url], cwd: null });
    expect(planOpen(url, 'mbp', 'win32')).toEqual({ kind: 'run', argv: ['explorer.exe', url.url], cwd: null });
  });

  it('resumes a local session in its cwd and a remote one over ssh', () => {
    expect(planOpen(terminal, 'mbp', 'darwin')).toEqual({ kind: 'run', argv: ['codex', 'resume', 's-1'], cwd: '/work/repo' });
    expect(planOpen({ ...terminal, host: 'localhost' }, 'mbp', 'darwin')).toMatchObject({ argv: ['codex', 'resume', 's-1'] });
    expect(planOpen(terminal, 'studio', 'darwin')).toEqual({ kind: 'run', argv: ['ssh', '-t', 'mbp', 'codex', 'resume', 's-1'], cwd: null });
  });

  it('runs the planned argv through the executor and reports a failing exit code', async () => {
    const ok = recorder();
    const opened = await runOpen(terminal, { localHost: 'mbp', platform: 'darwin', print: false, execute: ok.execute });
    expect(ok.calls).toEqual([{ argv: ['codex', 'resume', 's-1'], cwd: '/work/repo' }]);
    expect(opened.ok && describeOpen(opened.value)).toBe('opened: codex resume s-1 (in /work/repo)');
    const failing = recorder(127);
    expect(await runOpen(url, { localHost: 'mbp', platform: 'linux', print: false, execute: failing.execute }))
      .toMatchObject({ ok: false, error: { code: 'internal', message: 'xdg-open exited with code 127' } });
  });

  it('only prints with --print and never runs a copy action', async () => {
    const printed = recorder();
    const result = await runOpen(url, { localHost: 'mbp', platform: 'darwin', print: true, execute: printed.execute });
    expect(result).toMatchObject({ ok: true, value: { ran: false, step: { argv: ['open', url.url] } } });
    expect(result.ok && describeOpen(result.value)).toBe(`run: open ${url.url}`);
    const copied = await runOpen(copy, { localHost: 'mbp', platform: 'darwin', print: false, execute: printed.execute });
    expect(copied.ok && describeOpen(copied.value)).toBe('Antigravity conversation id: conv-1');
    expect(printed.calls).toEqual([]);
  });
});
