import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Identity } from '@taskoid/domain';
import { API_ROUTES } from '@taskoid/contract';
import { catalogFixture } from '#core/testing/project-catalog.js';
import { baseDeps } from './testing.js';
import { registerProjectRoutes } from './project-routes.js';

const setup = () => {
  const f = catalogFixture();
  const app = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
  app.use('*', async (c, next) => { c.set('identity', f.ctx.identity); c.set('sessionId', 'session'); await next(); });
  registerProjectRoutes(app, { ...baseDeps(), ...f.deps });
  const request = (route: { path: string; method: string }, input?: unknown, id?: string, query = '', headers: Record<string, string> = {}) => app.request(route.path.replace(':id', id ?? 'bad') + query, {
    method: route.method, headers: { 'content-type': 'application/json', ...headers }, ...(route.method === 'GET' ? {} : { body: JSON.stringify(input ?? {}) }),
  });
  return { ...f, app, request };
};
describe('catalog HTTP contracts', () => {
  it('serves all reads and writes, previews and stored replay headers', async () => {
    const f = setup();
    expect((await f.request(API_ROUTES.projectCreate, { key: 'ONE', name: 'One' })).status).toBe(200);
    const projectId = f.publicId('prj', f.state.projects[0]?.id);
    const statusId = f.publicId('sts', f.state.statuses.find((s) => s.name === 'Review')?.id);
    await f.request(API_ROUTES.sectionCreate, { projectId, name: 'First' });
    const sectionId = f.publicId('sec', f.state.sections[0]?.id);
    for (const [route, input, id] of [
      [API_ROUTES.projectCreate, { key: 'TWO', name: 'Two' }, undefined],
      [API_ROUTES.projectUpdate, { name: 'Renamed' }, projectId],
      [API_ROUTES.projectArchive, {}, projectId], [API_ROUTES.projectUnarchive, {}, projectId],
      [API_ROUTES.statusCreate, { projectId, name: 'Extra', category: 'started' }, undefined],
      [API_ROUTES.statusUpdate, { name: 'Reviewed' }, statusId],
      [API_ROUTES.sectionCreate, { projectId, name: 'Extra' }, undefined],
      [API_ROUTES.sectionUpdate, { name: 'Renamed' }, sectionId], [API_ROUTES.sectionArchive, {}, sectionId],
      [API_ROUTES.statusDelete, {}, statusId], [API_ROUTES.sectionDelete, {}, sectionId], [API_ROUTES.projectDelete, {}, projectId],
    ] as const) {
      const key = route.method + route.path;
      expect((await f.request(route, input, id, '?dryRun=true', { 'Idempotency-Key': key })).status).toBe(200);
      const applied = await f.request(route, input, id, '', { 'Idempotency-Key': key });
      expect(applied.status, key + ' ' + await applied.clone().text()).toBe(200);
      const replay = await f.request(route, input, id, '', { 'Idempotency-Key': key });
      expect(applied.headers.get('etag')).toMatch(/^"[1-9][0-9]*"$/);
      expect(replay.headers.get('etag')).toBe(applied.headers.get('etag'));
      expect(replay.headers.get('cache-control')).toBe('no-store');
      expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
      expect(await replay.text()).toBe(await applied.text());
    }
    const live = f.state.projects.find((p) => p.deletedAt === null);
    const liveProjectId = f.publicId('prj', live?.id);
    const liveStatusId = f.publicId('sts', f.state.statuses.find((s) => s.projectId === live?.id)?.id);
    await f.request(API_ROUTES.sectionCreate, { projectId: liveProjectId, name: 'New' });
    const liveSectionId = f.publicId('sec', f.state.sections.at(-1)?.id);
    for (const [route, id, query] of [[API_ROUTES.projects, undefined, ''], [API_ROUTES.projectGet, liveProjectId, ''], [API_ROUTES.statuses, undefined, '?projectId=' + liveProjectId], [API_ROUTES.statusGet, liveStatusId, ''], [API_ROUTES.sections, undefined, '?projectId=' + liveProjectId], [API_ROUTES.sectionGet, liveSectionId, '']] as const) expect((await f.request(route, undefined, id, query)).status).toBe(200);
  });
  it('every catalog write rejects malformed JSON, invalid metadata, invalid payload and denied authorization', async () => {
    const f = setup();
    for (const route of Object.values(API_ROUTES).filter((route) => /^\/api\/v1\/(projects|statuses|sections)/.test(route.path) && route.method !== 'GET')) {
      const invalid = await f.app.request(route.path.replace(':id', 'bad'), { method: route.method, body: '{' });
      expect(invalid.status).toBe(400);
      expect((await f.request(route, {}, undefined, '?unknown=true')).status).toBe(400);
      expect((await f.request(route, { unknown: true })).status).toBe(400);
      f.ctx.identity.staffRole = null;
      expect((await f.request(route, {})).status).toBe(403);
      f.ctx.identity.staffRole = 'owner';
    }
  });
});

it('all catalog mutations report exact unknownFields including empty-body intents', async () => {
  const f = setup();
  for (const route of Object.values(API_ROUTES).filter((route) => /^\/api\/v1\/(projects|statuses|sections)/.test(route.path) && route.method !== 'GET')) {
    const response = await f.request(route, { ...(route === API_ROUTES.projectCreate ? { key: 'ONE', name: 'One' } : {}), extra: true, position: 1 });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ details: { unknownFields: route === API_ROUTES.statusUpdate || route === API_ROUTES.sectionUpdate ? ['extra'] : ['extra', 'position'] } });
  }
});

it('POST and PATCH reject invalid decoded parent ids instead of returning internal errors', async () => {
  const f = setup();
  await f.request(API_ROUTES.projectCreate, { key: 'ONE', name: 'One' });
  const id = f.publicId('prj', f.state.projects[0]?.id);
  for (const route of [API_ROUTES.projectCreate, API_ROUTES.projectUpdate]) {
    expect((await f.request(route, { key: 'NEW', name: 'New', parentId: 'prj_11111111111111111111111111' }, id)).status).toBe(400);
    expect((await f.request(route, { key: 'NEW', name: 'New', parentId: f.publicId('prj', f.deps.ids.nextId()) }, id)).status).toBe(409);
  }
});
