import { afterEach, describe, expect, it, vi } from 'vitest';

import { copyText, taskLink } from './clipboard.js';

describe('taskLink', () => {
  it('points the current page at the task and drops the inspector tab', () => {
    expect(taskLink('INB-7', 'https://acme.example/app/tasks?view=board&task=INB-1&tab=activity')).toBe('https://acme.example/app/tasks?view=board&task=INB-7');
  });
});

describe('copyText', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports whether the clipboard took the text', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.resolve() } });
    expect(await copyText('INB-1')).toBe(true);
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
    expect(await copyText('INB-1')).toBe(false);
    vi.stubGlobal('navigator', {});
    expect(await copyText('INB-1')).toBe(false);
  });
});
