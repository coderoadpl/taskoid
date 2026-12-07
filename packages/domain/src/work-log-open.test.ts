import { describe, expect, it } from 'vitest';
import { buildT3ThreadUrl, deriveWorkLogOpen, isSshSafeHost, parseT3ThreadUrl, t3HostSchema, type WorkLogOpenSource } from './work-log-open.js';

const base: WorkLogOpenSource = {
  agentKind: 'claude-code', nativeSessionId: 'session-1', nativeThreadId: null, t3EnvironmentId: null, t3ThreadId: null,
  threadUrl: null, host: 'mbp', cwd: '/work/repo', repoRoot: '/work/repo',
};

describe('T3 thread links', () => {
  it('parses only canonical https app.t3.codes thread links', () => {
    expect(parseT3ThreadUrl('https://app.t3.codes/threads/env-1/thread-1')).toEqual({ environmentId: 'env-1', threadId: 'thread-1' });
    expect(parseT3ThreadUrl('https://app.t3.codes/threads/env%201/thread-1')).toEqual({ environmentId: 'env 1', threadId: 'thread-1' });
    for (const url of [
      't3-thread://env-1/thread-1', 'http://app.t3.codes/threads/env-1/thread-1', 'https://evil.t3.codes/threads/env-1/thread-1',
      'https://app.t3.codes/threads/env-1', 'https://app.t3.codes/threads/env-1/thread-1/extra', 'https://app.t3.codes/threads/env-1/thread-1?x=1',
      'https://app.t3.codes/threads/env-1/thread-1#frag', 'https://user@app.t3.codes/threads/env-1/thread-1', 'https://app.t3.codes:444/threads/e/t',
      'https://app.t3.codes/threads/env-1/t3-thread%3A%2F%2Fx', 'https://app.t3.codes/projects/env-1/thread-1', 'not a url',
      'https://app.t3.codes/threads/./thread-1', 'https://app.t3.codes/threads/../thread-1', 'https://app.t3.codes/threads/env-1/.',
      'https://app.t3.codes/threads/env-1/..', 'https://app.t3.codes/threads/%2e/thread-1', 'https://app.t3.codes/threads/env-1/%2e%2e',
      'https://app.t3.codes/threads/env-1/%2E%2E', 'https://app.t3.codes/threads/a/b/../c', 'https://app.t3.codes/threads/env-1/thread-1/',
      'https://app.t3.codes/threads/env-1/thread%2F1', 'https://app.t3.codes//threads/env-1/thread-1',
    ]) expect(parseT3ThreadUrl(url), url).toBeNull();
  });

  it('builds a link that parses back to the same ids', () => {
    const url = buildT3ThreadUrl('env 1', 'thread-1');
    expect(url).toBe('https://app.t3.codes/threads/env%201/thread-1');
    expect(url === null ? null : parseT3ThreadUrl(url)).toEqual({ environmentId: 'env 1', threadId: 'thread-1' });
    for (const [environmentId, threadId] of [['env-1', 'thread/1'], ['.', 'thread-1'], ['env-1', '..'], ['', 'thread-1']] as const) {
      expect(buildT3ThreadUrl(environmentId, threadId), `${environmentId} ${threadId}`).toBeNull();
    }
  });

  it('rejects hosts that ssh would read as an option', () => {
    expect(isSshSafeHost('mbp.local')).toBe(true);
    expect(isSshSafeHost('-oProxyCommand=x')).toBe(false);
    expect(isSshSafeHost('mbp other')).toBe(false);
    expect(t3HostSchema.safeParse('mbp\n').success).toBe(false);
  });
});

describe('deriveWorkLogOpen', () => {
  it('opens a T3 thread with its own environment first, then the host mapping', () => {
    const t3 = { ...base, agentKind: 't3-code' as const, t3ThreadId: 'thread-1' };
    expect(deriveWorkLogOpen({ ...t3, t3EnvironmentId: 'env-own' }, new Map([['mbp', 'env-mapped']])))
      .toEqual({ kind: 'url', url: 'https://app.t3.codes/threads/env-own/thread-1' });
    expect(deriveWorkLogOpen(t3, new Map([['mbp', 'env-mapped']]))).toEqual({ kind: 'url', url: 'https://app.t3.codes/threads/env-mapped/thread-1' });
    expect(deriveWorkLogOpen(t3)).toMatchObject({ kind: 'copy', text: 'thread-1' });
    expect(deriveWorkLogOpen(t3, new Map([['mbp', 'bad env']]))).toMatchObject({ kind: 'copy', text: 'thread-1' });
  });

  it('prefers a T3 thread over a stored thread url and opens only https urls', () => {
    expect(deriveWorkLogOpen({ ...base, agentKind: 'other', threadUrl: 'https://example.com/chat/1' })).toEqual({ kind: 'url', url: 'https://example.com/chat/1' });
    expect(deriveWorkLogOpen({ ...base, agentKind: 'other', threadUrl: 'http://example.com/chat/1' })).toMatchObject({ kind: 'copy', text: 'session-1' });
    expect(deriveWorkLogOpen({ ...base, threadUrl: 'https://example.com/x', t3ThreadId: 't', t3EnvironmentId: 'e' }))
      .toEqual({ kind: 'url', url: 'https://app.t3.codes/threads/e/t' });
  });

  it('resumes Claude Code and Codex sessions with argv built from the agent kind and session id', () => {
    expect(deriveWorkLogOpen(base)).toEqual({
      kind: 'terminal', agentKind: 'claude-code', sessionId: 'session-1', host: 'mbp', cwd: '/work/repo', argv: ['claude', '--resume', 'session-1'],
    });
    expect(deriveWorkLogOpen({ ...base, agentKind: 'codex', nativeThreadId: 'thread-9' }))
      .toMatchObject({ agentKind: 'codex', sessionId: 'thread-9', argv: ['codex', 'resume', 'thread-9'] });
    expect(deriveWorkLogOpen({ ...base, host: '-oProxyCommand=evil' })).toMatchObject({ kind: 'copy', text: 'session-1' });
  });

  it('copies a session id that is not safe to put on a command line', () => {
    for (const sessionId of ['-x', 'a b', 'x;rm', '$(id)', '`id`', 'a\nb', '.hidden']) {
      expect(deriveWorkLogOpen({ ...base, nativeSessionId: sessionId }), sessionId).toEqual({ kind: 'copy', text: sessionId, label: 'Claude Code session id' });
    }
  });

  it('copies Antigravity conversation ids with the workspace and any other session id', () => {
    expect(deriveWorkLogOpen({ ...base, agentKind: 'antigravity' })).toEqual({ kind: 'copy', text: 'session-1', label: 'Antigravity conversation id (workspace /work/repo)' });
    expect(deriveWorkLogOpen({ ...base, agentKind: 'antigravity', cwd: null, repoRoot: null })).toEqual({ kind: 'copy', text: 'session-1', label: 'Antigravity conversation id' });
    expect(deriveWorkLogOpen({ ...base, agentKind: 'other' })).toEqual({ kind: 'copy', text: 'session-1', label: 'Agent session id' });
    expect(deriveWorkLogOpen({ ...base, agentKind: 't3-code' })).toEqual({ kind: 'copy', text: 'session-1', label: 'T3 Code session id' });
  });
});
