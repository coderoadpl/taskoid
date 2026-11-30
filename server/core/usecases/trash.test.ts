import { describe, expect, it, vi } from 'vitest';
import { decodeCursor, encodeCursor } from '@taskoid/contract';
import { catalogFixture } from '../testing/project-catalog.js';
import { listTrash } from './trash.js';

const item = (id: string, deletedAt: string) => ({ entityType: 'task' as const, id, name: 'Task', ref: 'INB-1', projectId: '019b0000-0000-7000-8000-00000000000a',
  deletedAt, deletedByActorId: '019b0000-0000-7000-8000-00000000000b', version: 2 });

describe('trash listing', () => {
  it('authorizes, maps public ids and pages on deletedAt and id', async () => {
    const f = catalogFixture();
    const list = vi.fn(async () => [item('019b0000-0000-7000-8000-000000000001', '2026-11-24T00:00:02.000Z'), item('019b0000-0000-7000-8000-000000000002', '2026-11-24T00:00:01.000Z')]);
    const cursor = encodeCursor({ createdAt: '2026-11-24T00:00:03.000Z', id: '019b0000-0000-7000-8000-000000000003' });
    const result = await listTrash(f.ctx, { limit: '1', cursor, entityType: 'task' }, { trash: { list } });
    expect(list).toHaveBeenCalledWith('tenant', { after: { deletedAt: '2026-11-24T00:00:03.000Z', id: '019b0000-0000-7000-8000-000000000003' }, limit: 2, entityType: 'task' });
    if (!result.ok) throw new Error('Expected a page');
    expect(result.value.items).toEqual([expect.objectContaining({ id: expect.stringMatching(/^tsk_/), projectId: expect.stringMatching(/^prj_/), deletedByActorId: expect.stringMatching(/^act_/) })]);
    expect(decodeCursor(result.value.nextCursor ?? '')).toEqual({ createdAt: '2026-11-24T00:00:02.000Z', id: '019b0000-0000-7000-8000-000000000001' });
  });

  it('returns a last page, rejects unknown filters and denies visitors before reading', async () => {
    const f = catalogFixture();
    const list = vi.fn(async () => [{ ...item('019b0000-0000-7000-8000-000000000001', '2026-11-24T00:00:02.000Z'), entityType: 'label' as const, ref: null, projectId: null, deletedByActorId: null }]);
    expect(await listTrash(f.ctx, {}, { trash: { list } })).toMatchObject({ ok: true, value: { items: [{ id: expect.stringMatching(/^lbl_/), projectId: null, deletedByActorId: null }], nextCursor: null } });
    expect(await listTrash(f.ctx, { entityType: 'invalid' }, { trash: { list } })).toMatchObject({ ok: false, error: { code: 'validation' } });
    const visitor = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null } };
    list.mockClear();
    expect(await listTrash(visitor, {}, { trash: { list } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(list).not.toHaveBeenCalled();
  });
});
