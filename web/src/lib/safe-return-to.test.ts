import { describe, expect, it } from 'vitest';

import { safeReturnTo } from './safe-return-to.js';

describe('safeReturnTo', () => {
  it('keeps a same-origin relative path with its query', () => {
    const consent = '/oauth/authorize?client_id=taskoid-cli&redirect_uri=http%3A%2F%2F127.0.0.1%2Fcallback&state=s1&scope=tasks%3Aread';
    expect(safeReturnTo(consent)).toBe(consent);
    expect(safeReturnTo('/app/settings')).toBe('/app/settings');
  });

  it('keeps a normalized path inside the origin', () => {
    expect(safeReturnTo('/a/../oauth/authorize?client_id=c&state=s')).toBe('/oauth/authorize?client_id=c&state=s');
    expect(safeReturnTo('/./app/settings#tab')).toBe('/app/settings#tab');
  });

  it.each([
    null,
    undefined,
    '',
    'app',
    '//evil.test',
    '//evil.test/oauth/authorize',
    '/\\evil.test',
    '/\\/evil.test',
    'http://evil.test',
    'https://evil.test/oauth/authorize',
    'javascript:alert(1)',
    '/%2f%2fevil.test',
    '/%2F%2Fevil.test',
    '/%5cevil.test',
    '/app\n//evil.test',
    '/app\r\nSet-Cookie: x=1',
    '/app\t',
    '/app%0a',
    '/%E0%A4%A',
    '/login',
    '/login?returnTo=/login',
    '/login/',
    '/a/../login',
    '/a/..//evil.example',
    '/.//evil.example',
    '/%2e//evil.example',
    '/%2E//evil.example',
    '/%2e%2e//evil.example',
    '/a/..///evil.example',
    '/a/..\\/evil.example',
    '/a/%2e%2e//evil.example',
    '/./%2e//evil.example?x=1',
  ])('rejects %j', (raw) => {
    expect(safeReturnTo(raw)).toBeNull();
  });
});
