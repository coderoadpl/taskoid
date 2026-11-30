import { describe, expect, it } from 'vitest';

import { taskLink } from './clipboard.js';

describe('taskLink', () => {
  it('points the current page at the task and drops the inspector tab', () => {
    expect(taskLink('INB-7', 'https://acme.example/app/tasks?view=board&task=INB-1&tab=activity')).toBe('https://acme.example/app/tasks?view=board&task=INB-7');
  });
});
