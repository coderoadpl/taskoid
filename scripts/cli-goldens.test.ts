import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createGoldenNormalizer, listGoldens, readGolden, removeGolden, writeGolden } from './cli-goldens.js';

const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'goldens-test-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('createGoldenNormalizer', () => {
  it('aliases ids per kind in first-seen order and keeps repeated ids recognisable', () => {
    const normalize = createGoldenNormalizer('http://localhost:41234');
    expect(normalize({
      project: 'prj_01m875289ee1n8amcqhxtyj25t',
      other: 'prj_01m875v4f4e7d9c1cgda8h2psg',
      again: 'see /api/v1/projects/prj_01m875289ee1n8amcqhxtyj25t',
      workLog: 'wl_01m875289ee1n8amcqhxtyj25t',
      uuid: '018F1234-5678-7000-8000-000000000001',
      bare: 'demo-user-018f1234567870008000000000000001',
      user: 'Fzr4KJSzuBAqqzxOHBw237S2WDQv3slg',
      workspace: 'personal-Fzr4KJSzuBAqqzxOHBw237S2WDQv3slg',
    })).toEqual({
      project: '<prj#1>',
      other: '<prj#2>',
      again: 'see /api/v1/projects/<prj#1>',
      workLog: '<wl#1>',
      uuid: '<uuid#1>',
      bare: 'demo-user-<uuid#1>',
      user: '<auth-id#1>',
      workspace: 'personal-<auth-id#1>',
    });
  });

  it('aliases a Better Auth id that has no digit or only one letter case, but only as a whole value or after personal-', () => {
    const normalize = createGoldenNormalizer('http://localhost:41234');
    const lettersOnly = 'a'.repeat(16) + 'B'.repeat(16);
    const lowercaseOnly = 'abcdefghijklmnopqrstuvwxyzabcdef';
    expect(normalize({
      userId: lettersOnly, slug: `personal-${lowercaseOnly}`, sessionId: '0123456789ABCDEFGHIJ0123456789AB',
      prose: `the run ${lettersOnly} stays inside a sentence`, longer: `${lettersOnly}x`,
    })).toEqual({
      userId: '<auth-id#1>', slug: 'personal-<auth-id#2>', sessionId: '<auth-id#3>',
      prose: `the run ${lettersOnly} stays inside a sentence`, longer: `${lettersOnly}x`,
    });
  });

  it('masks volatile keys, instants and the origin but keeps stable values exact', () => {
    const normalize = createGoldenNormalizer('http://localhost:41234');
    expect(normalize({
      token: 'secret', host: 'my-laptop', requestId: 'r', nextCursor: 'abc', contentVersion: 'k3j', today: '2026-12-07',
      keptToday: { today: 'not-a-date' },
      version: '0.1.0', entity: { version: 3, nextCursor: null },
      createdAt: '2026-11-24T16:08:47.660Z', offset: 'at 2026-11-24T16:08:47+01:00', due: { date: '2026-12-01' },
      origins: ['http://localhost:41234'], priority: 2, blocked: false, note: null,
      lowercase: 'thirty-two letters abcdefghijklmnopqrstuvwxyzabcdef',
    })).toEqual({
      token: '<token>', host: '<host>', requestId: '<request-id>', nextCursor: '<cursor>', contentVersion: '<content-version>', today: '<today>',
      keptToday: { today: 'not-a-date' },
      version: '<version>', entity: { version: 3, nextCursor: null },
      createdAt: '<timestamp>', offset: 'at <timestamp>', due: { date: '2026-12-01' },
      origins: ['<origin>'], priority: 2, blocked: false, note: null,
      lowercase: 'thirty-two letters abcdefghijklmnopqrstuvwxyzabcdef',
    });
  });

  it('masks the scenario work directory and its real path, the longer one first', () => {
    const normalize = createGoldenNormalizer('http://localhost:41234', ['/tmp/tsk/goldens-1', '/private/tmp/tsk/goldens-1', '']);
    expect(normalize({
      cwd: '/private/tmp/tsk/goldens-1/fixtures/repo',
      configPath: '/tmp/tsk/goldens-1/fixtures/.taskoid.json',
      line: 'convert\tdry-run\t/private/tmp/tsk/goldens-1/a -> /private/tmp/tsk/goldens-1/b',
      other: '/var/elsewhere',
    })).toEqual({
      cwd: '<work-dir>/fixtures/repo',
      configPath: '<work-dir>/fixtures/.taskoid.json',
      line: 'convert\tdry-run\t<work-dir>/a -> <work-dir>/b',
      other: '/var/elsewhere',
    });
  });

  it('masks only its own keys, never names inherited from Object.prototype', () => {
    const normalize = createGoldenNormalizer('http://localhost:41234');
    const details = { constructor: 'kept', toString: 'kept too', hasOwnProperty: 'and this' };
    expect(JSON.stringify(normalize({ details }))).toBe(JSON.stringify({ details }));
  });

  it('normalizes a string value that is itself a JSON document, as an MCP tool result text', () => {
    const normalize = createGoldenNormalizer('http://localhost:41234');
    const user = 'nkXcb1bN0jKSP1IjeR1omfG4VKERFDsm';
    const envelope = { ok: true, data: { createdBy: user, id: 'tsk_01m875289ee1n8amcqhxtyj25t' }, meta: { requestId: 'r1', nextCursor: 'WyIyMDI2Il0' } };
    expect(normalize({
      content: [{ type: 'text', text: JSON.stringify(envelope) }],
      structuredContent: envelope,
      prose: '{ not json',
      list: '[1,2]',
    })).toEqual({
      content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { createdBy: '<auth-id#1>', id: '<tsk#1>' }, meta: { requestId: '<request-id>', nextCursor: '<cursor>' } }) }],
      structuredContent: { ok: true, data: { createdBy: '<auth-id#1>', id: '<tsk#1>' }, meta: { requestId: '<request-id>', nextCursor: '<cursor>' } },
      prose: '{ not json',
      list: '[1,2]',
    });
  });

  it('normalizes an embedded JSON document that starts with whitespace', () => {
    const normalize = createGoldenNormalizer('http://localhost:41234');
    const envelope = { ok: true, data: { id: 'tsk_01m875289ee1n8amcqhxtyj25t' }, meta: { nextCursor: 'WyIyMDI2Il0' } };
    expect(normalize({ text: `\n  ${JSON.stringify(envelope, null, 2)}\n`, list: ` \t[${JSON.stringify(envelope)}]` })).toEqual({
      text: JSON.stringify({ ok: true, data: { id: '<tsk#1>' }, meta: { nextCursor: '<cursor>' } }),
      list: JSON.stringify([{ ok: true, data: { id: '<tsk#1>' }, meta: { nextCursor: '<cursor>' } }]),
    });
  });
});

describe('golden files', () => {
  it('round-trips, lists and removes records', () => {
    const dir = scratch();
    expect(listGoldens(dir)).toEqual([]);
    expect(readGolden('version', dir)).toBeNull();
    writeGolden('version', { argv: ['--json', 'version'], exitCode: 0, stdout: { ok: true } }, dir);
    writeFileSync(join(dir, 'notes.txt'), 'ignored');
    expect(listGoldens(dir)).toEqual(['version']);
    expect(readGolden('version', dir)).toEqual({ argv: ['--json', 'version'], exitCode: 0, stdout: { ok: true } });
    removeGolden('version', dir);
    expect(listGoldens(dir)).toEqual([]);
  });

  it('treats a missing directory as an empty corpus and rejects malformed records', () => {
    const dir = scratch();
    expect(listGoldens(join(dir, 'absent'))).toEqual([]);
    writeFileSync(join(dir, 'bad.json'), JSON.stringify({ argv: [], exitCode: 0, stdout: null }));
    expect(() => readGolden('bad', dir)).toThrow();
  });
});
