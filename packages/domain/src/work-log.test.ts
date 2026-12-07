import { describe, expect, it } from 'vitest';
import {
  deriveWorkLogState, stripUrlUserinfo, WORK_LOG_STALLED_AFTER_MS, workLogArtifactSchema, workLogRepositoryUrlSchema, workLogResumeSchema,
  workLogSummarySchema, workLogThreadUrlSchema,
} from './work-log.js';

describe('stripUrlUserinfo', () => {
  it('removes a token and a user name from a URL', () => {
    expect(stripUrlUserinfo('https://x-access-token:ghp_secret@github.com/coderoadpl/taskoid.git'))
      .toBe('https://github.com/coderoadpl/taskoid.git');
    expect(stripUrlUserinfo('ssh://git@github.com/coderoadpl/taskoid.git')).toBe('ssh://github.com/coderoadpl/taskoid.git');
  });

  it('keeps a URL without userinfo byte for byte', () => {
    expect(stripUrlUserinfo('https://github.com')).toBe('https://github.com');
  });

  it('keeps the scp-like git form and reduces any other scp user to host:path', () => {
    expect(stripUrlUserinfo('git@github.com:o/r.git')).toBe('git@github.com:o/r.git');
    expect(stripUrlUserinfo('github.com:o/r.git')).toBe('github.com:o/r.git');
    expect(stripUrlUserinfo('user:secret@github.com:o/r.git')).toBe('github.com:o/r.git');
    expect(stripUrlUserinfo('git:secret@github.com:o/r.git')).toBe('github.com:o/r.git');
    expect(stripUrlUserinfo('x-access-token@github.com:o/r.git')).toBe('github.com:o/r.git');
  });

  it('strips userinfo from git+ssh URLs and throws on an unrecognized address', () => {
    expect(stripUrlUserinfo('git+ssh://user:pass@host/o/r')).toBe('git+ssh://host/o/r');
    expect(() => stripUrlUserinfo('user:secret@example.com/repo.git')).toThrow();
    expect(() => stripUrlUserinfo('http:/user:pass@host/o/r')).toThrow();
  });
});

describe('work log URL schemas', () => {
  const valid = (schema: typeof workLogThreadUrlSchema, value: string) => schema.safeParse(value).success;

  it('accepts only absolute http and https thread URLs', () => {
    expect(valid(workLogThreadUrlSchema, 'https://app.t3.codes/threads/env/thread')).toBe(true);
    expect(valid(workLogThreadUrlSchema, 'HTTP://example.com/x')).toBe(true);
    for (const value of [
      't3-thread://env/thread', 'javascript:alert(1)', 'http:/user:pass@host/o/r', 'https:\\\\user:pass@host/o/r',
      'https://user:pass@host:badport/o/r', 'https://host/a\\b', 'https://host/\u0007', `https://host/${'a'.repeat(2048)}`, 'ssh://git@host/o/r',
    ]) expect(valid(workLogThreadUrlSchema, value), value).toBe(false);
  });

  it('accepts repository URLs and scp-like addresses and rejects lookalikes', () => {
    for (const value of [
      'https://github.com/o/r.git', 'ssh://git@github.com/o/r.git', 'git://host/o/r', 'git+ssh://user:pass@host/o/r', 'git+https://host/o/r',
      'git@github.com:o/r.git', 'user:secret@github.com:o/r.git', 'x-access-token@github.com:o/r.git',
    ]) expect(valid(workLogRepositoryUrlSchema, value), value).toBe(true);
    for (const value of [
      'http:/user:pass@host/o/r', 'https:\\\\user:pass@host/o/r', 'https://user:pass@host:badport/o/r', 'ftp://host/o/r', 'file:///etc/passwd',
      'javascript:alert(1)', 'data:text/html,x', 'user:secret@example.com/repo.git', 'git@github.com:/abs', 't3-thread://env/thread',
      'git@github.com:o\\r.git', 'github.com:o/r\\..\\x', 'ssh:///o/r', 'git:///o/r', 'git+ssh://user@/o/r',
    ]) expect(valid(workLogRepositoryUrlSchema, value), value).toBe(false);
    expect(() => stripUrlUserinfo('user:secret@github.com:o\\r.git')).toThrow();
    expect(() => stripUrlUserinfo('ssh:///o/r')).toThrow();
  });
});

describe('deriveWorkLogState', () => {
  const at = Date.parse('2026-12-07T12:00:00.000Z');
  const ago = (ms: number) => new Date(at - ms).toISOString();

  it('marks a live log stalled at exactly 24 h without activity and not one second earlier', () => {
    expect(deriveWorkLogState({ state: 'active', lastActivityAt: ago(WORK_LOG_STALLED_AFTER_MS - 1000) }, at)).toBe('active');
    expect(deriveWorkLogState({ state: 'waiting', lastActivityAt: ago(WORK_LOG_STALLED_AFTER_MS) }, at)).toBe('stalled');
    expect(deriveWorkLogState({ state: 'idle', lastActivityAt: ago(WORK_LOG_STALLED_AFTER_MS + 1) }, at)).toBe('stalled');
  });

  it('never marks a terminal log stalled', () => {
    for (const state of ['ended', 'failed', 'interrupted'] as const) {
      expect(deriveWorkLogState({ state, lastActivityAt: ago(2 * WORK_LOG_STALLED_AFTER_MS) }, at)).toBe(state);
    }
  });
});

describe('work log value schemas', () => {
  it('accepts resume only as an argv', () => {
    expect(workLogResumeSchema.safeParse({ executable: 'claude', args: ['--resume', 'abc'] }).success).toBe(true);
    expect(workLogResumeSchema.safeParse('claude --resume abc').success).toBe(false);
    expect(workLogResumeSchema.safeParse({ executable: 'claude\n--resume', args: [] }).success).toBe(false);
  });

  it('limits the summary to 4 KiB of UTF-8', () => {
    expect(workLogSummarySchema.safeParse('a'.repeat(4096)).success).toBe(true);
    expect(workLogSummarySchema.safeParse('ż'.repeat(2049)).success).toBe(false);
  });

  it('accepts only the documented artifact kinds', () => {
    expect(workLogArtifactSchema.safeParse({ kind: 'pr', value: 'https://github.com/o/r/pull/1' }).success).toBe(true);
    expect(workLogArtifactSchema.safeParse({ kind: 'issue', value: '1' }).success).toBe(false);
  });
});
