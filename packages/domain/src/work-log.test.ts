import { describe, expect, it } from 'vitest';
import { stripUrlUserinfo, workLogArtifactSchema, workLogResumeSchema, workLogSummarySchema } from './work-log.js';

describe('stripUrlUserinfo', () => {
  it('removes a token and a user name from a URL', () => {
    expect(stripUrlUserinfo('https://x-access-token:ghp_secret@github.com/coderoadpl/taskoid.git'))
      .toBe('https://github.com/coderoadpl/taskoid.git');
    expect(stripUrlUserinfo('ssh://git@github.com/coderoadpl/taskoid.git')).toBe('ssh://github.com/coderoadpl/taskoid.git');
  });

  it('keeps a URL without userinfo byte for byte', () => {
    expect(stripUrlUserinfo('https://github.com')).toBe('https://github.com');
  });

  it('keeps the scp-like git form and strips a password from a scheme-less address', () => {
    expect(stripUrlUserinfo('git@github.com:coderoadpl/taskoid.git')).toBe('git@github.com:coderoadpl/taskoid.git');
    expect(stripUrlUserinfo('user:secret@example.com/repo.git')).toBe('example.com/repo.git');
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
