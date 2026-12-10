import { describe, expect, it, vi } from 'vitest';
import { createCommandClient } from './client.js';
import { EPIC_ID, TASK_ID } from './fixtures.js';
import { epicLink, taskLink } from './links.js';

const preferences = { origin: 'https://owner.example.ts.net/', workspace: 'private-work' };
const createFetch = () => vi.fn<typeof fetch>().mockImplementation(async (_input, init) =>
  init?.method === 'GET'
    ? Response.json({ ok: true, data: { items: [], nextCursor: null } })
    : new Response(null, { status: 403 }),
);

const headersAt = (fetchImpl: ReturnType<typeof createFetch>, index: number) => new Headers(fetchImpl.mock.calls[index]?.[1]?.headers);

it('pins origin and workspace, sends attribution only on POST and keys only on create', async () => {
  const fetchImpl = createFetch();
  const client = createCommandClient(preferences, { fetchImpl, session: '00000000-0000-4000-8000-000000000001', defaultHost: 'owner-mac.local' });
  expect(await client().listTasks({ open: 'true' })).toMatchObject({ ok: true });
  await client().quickAddTask({ mode: 'preview', text: 'Replace gasket' });
  await client('once').quickAddTask({ mode: 'create', text: 'Replace gasket' });
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    'https://owner.example.ts.net/api/v1/tasks?open=true',
    'https://owner.example.ts.net/api/v1/tasks/quick',
    'https://owner.example.ts.net/api/v1/tasks/quick',
  ]);
  for (const [, init] of fetchImpl.mock.calls) expect(init?.redirect).toBe('error');
  expect(headersAt(fetchImpl, 0).get('X-Tenant')).toBe('private-work');
  expect(headersAt(fetchImpl, 0).get('Taskoid-Actor')).toBeNull();
  for (const index of [1, 2]) {
    const headers = headersAt(fetchImpl, index);
    expect(headers.get('X-Tenant')).toBe('private-work');
    expect(headers.get('Taskoid-Actor')).toBe('human');
    expect(headers.get('Taskoid-Host')).toBe('raycast-owner-mac.local');
    expect(headers.get('Taskoid-Session')).toBe('00000000-0000-4000-8000-000000000001');
    expect(headers.get('Authorization')).toBeNull();
  }
  expect(headersAt(fetchImpl, 1).get('Idempotency-Key')).toBeNull();
  expect(headersAt(fetchImpl, 2).get('Idempotency-Key')).toBe('once');
});

it('honors a host override and assigns a different audit session per command', async () => {
  const fetchImpl = createFetch();
  const settings = { ...preferences, host: ' desk ' };
  const first = createCommandClient(settings, { fetchImpl });
  const second = createCommandClient(settings, { fetchImpl });
  for (const factory of [first, first, second]) await factory().quickAddTask({ text: 'Call' });
  const session = headersAt(fetchImpl, 0).get('Taskoid-Session');
  expect(session).toMatch(/^[a-f0-9-]{36}$/);
  expect(headersAt(fetchImpl, 1).get('Taskoid-Session')).toBe(session);
  expect(headersAt(fetchImpl, 2).get('Taskoid-Session')).not.toBe(session);
  expect(headersAt(fetchImpl, 2).get('Taskoid-Host')).toBe('raycast-desk');
});

it.each(['http://example.test', 'https://u:p@example.test', 'https://example.test/api', 'https://example.test/?x=1', 'https://example.test/#q', 'file:///tmp/taskoid', 'bad'])('rejects invalid origin %s', (origin) => {
  expect(createCommandClient({ ...preferences, origin })).toThrow(/Check Taskoid preferences: origin/);
});

it('permits HTTP on loopback and rejects invalid workspace and attribution', async () => {
  const fetchImpl = createFetch();
  await createCommandClient({ ...preferences, origin: 'http://127.0.0.1:46317' }, { fetchImpl })().listTasks();
  expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://127.0.0.1:46317/api/v1/tasks');
  expect(createCommandClient({ ...preferences, workspace: 'a/b' })).toThrow(/workspace/);
  expect(createCommandClient({ ...preferences, host: 'host\r\nAuthorization:' })).toThrow(/host label/);
  expect(() => createCommandClient(preferences)('not a key')).toThrow();
});

describe('native deep links', () => {
  it('uses the exact public ID with no origin, credentials or extra URL fields', () => {
    expect(taskLink(TASK_ID)).toBe(`taskoid://task/${TASK_ID}`);
    expect(epicLink(EPIC_ID)).toBe(`taskoid://epic/${EPIC_ID}`);
  });

  it.each([`${TASK_ID}/details`, `${TASK_ID}?x=1`, 'https://example.test', 'INB-1', EPIC_ID, '%2F..'])('rejects malformed or wrong-kind task IDs: %s', (id) => {
    expect(() => taskLink(id)).toThrow();
  });

  it('rejects task IDs on epic links', () => {
    expect(() => epicLink(TASK_ID)).toThrow();
  });
});
