import { describe, expect, it } from 'vitest';
import { writeHeadersSchema } from '@taskoid/contract';
import { hostHeaders } from './host-label.js';

describe('CLI host attribution', () => {
  it.each([
    ['workstation.example', 'workstation.example'],
    ['Żółw 東京 laptop', 'wlaptop'],
    ['a\tb\nc', 'abc'],
    ['x'.repeat(300), 'x'.repeat(255)],
  ])('sanitizes %s to a valid bounded HTTP label', (hostname, expected) => {
    const headers = hostHeaders(hostname);
    expect(headers).toEqual({ 'Taskoid-Host': expected });
    expect(writeHeadersSchema.safeParse(headers).success).toBe(true);
    expect(new Headers(headers).get('Taskoid-Host')).toBe(expected);
  });
  it.each(['', '東京', ' \t\n'])('omits an empty host label for %j', (hostname) => {
    expect(hostHeaders(hostname)).toEqual({});
  });
});
