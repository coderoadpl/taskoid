import { describe, expect, it } from 'vitest';
import { captureAntigravitySession, captureT3Thread } from './session-capture.js';

describe('captureT3Thread', () => {
  it('reads the T3 thread and environment from the environment variables', () => {
    expect(captureT3Thread({})).toEqual({ ok: true, value: null });
    expect(captureT3Thread({ T3CODE_THREAD_ID: 'thread-1' })).toEqual({ ok: true, value: { t3ThreadId: 'thread-1' } });
    expect(captureT3Thread({ T3CODE_THREAD_ID: ' thread-1 ', T3CODE_ENVIRONMENT_ID: 'env-1' }))
      .toEqual({ ok: true, value: { t3ThreadId: 'thread-1', t3EnvironmentId: 'env-1' } });
    expect(captureT3Thread({ T3CODE_THREAD_ID: 'https://app.t3.codes/threads/env-2/thread-2' }))
      .toEqual({ ok: true, value: { t3ThreadId: 'thread-2', t3EnvironmentId: 'env-2' } });
  });

  it('rejects internal T3 uris and malformed ids', () => {
    expect(captureT3Thread({ T3CODE_THREAD_ID: 't3-thread://env/thread' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(captureT3Thread({ T3CODE_THREAD_ID: 'a/b' })).toMatchObject({ ok: false });
    expect(captureT3Thread({ T3CODE_THREAD_ID: 'thread-1', T3CODE_ENVIRONMENT_ID: 'env\u0000' })).toMatchObject({ ok: false });
  });
});

describe('captureAntigravitySession', () => {
  it('takes the conversation id from the hook payload, then the environment', () => {
    expect(captureAntigravitySession({ conversationId: 'conv-1', workspaceRoot: '/work/repo', cwd: '/work/repo/sub' }, {}))
      .toEqual({ ok: true, value: { nativeSessionId: 'conv-1', cwd: '/work/repo/sub', repoRoot: '/work/repo' } });
    expect(captureAntigravitySession(undefined, { ANTIGRAVITY_CONVERSATION_ID: 'conv-2' })).toEqual({ ok: true, value: { nativeSessionId: 'conv-2' } });
    expect(captureAntigravitySession({ conversation_id: 'conv-3' }, { ANTIGRAVITY_CONVERSATION_ID: 'conv-2' })).toMatchObject({ value: { nativeSessionId: 'conv-3' } });
  });

  it('fails without a conversation id or with a non-object payload', () => {
    expect(captureAntigravitySession({}, {})).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(captureAntigravitySession('text', {})).toMatchObject({ ok: false });
  });
});
