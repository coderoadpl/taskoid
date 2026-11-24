import { expect, it } from 'vitest';
import { encodePublicId } from '@taskoid/domain';
import { taskCliUpdate } from './task-input.js';

const uuid = '019b0000-0000-7000-8000-000000000001';
it('CLI update covers writable fields, nulls and anchor-based moves', () => {
  const task = encodePublicId('tsk', uuid); const label = encodePublicId('lbl', uuid); const project = encodePublicId('prj', uuid);
  expect(taskCliUpdate({ title: 'Title', description: 'Description', status: encodePublicId('sts', uuid), section: 'null', parent: task, priority: '2',
    due: '2027-01-01', deadline: JSON.stringify({ kind: 'instant', at: '2027-01-01T12:00:00Z', tz: 'Europe/Warsaw' }), start: 'null', durationMinutes: '30', estimate: 'null',
    blocked: 'true', blockedReason: 'null', assignee: 'null', externalRefs: '[{"source":"import","id":"1"}]', labelAdd: [label], labelRemove: [label], before: task, cascade: 'cancel' }, project ?? undefined)).toMatchObject({
    title: 'Title', description: 'Description', projectId: project, parentId: task, sectionId: null, priority: 2, due: { kind: 'date', date: '2027-01-01' },
    deadline: { kind: 'instant', tz: 'Europe/Warsaw' }, start: null, durationMinutes: 30, estimate: null, blocked: true, blockedReason: null, assigneeActorId: null,
    externalRefs: [{ source: 'import', id: '1' }], labelIds: { add: [label], remove: [label] }, position: { before: task }, cascade: 'cancel',
  });
  expect(taskCliUpdate({ blocked: 'false', parent: 'null', label: [label], after: task }, undefined)).toMatchObject({ blocked: false, parentId: null, labelIds: [label], position: { after: task } });
  expect(() => taskCliUpdate({}, undefined)).toThrow('At least one task field');
});
it('CLI rejects ambiguous labels and malformed typed values before HTTP', () => {
  expect(() => taskCliUpdate({ label: [], labelAdd: [] }, undefined)).toThrow('Use --label');
  for (const raw of [{ blocked: 'yes' }, { due: '{bad' }, { priority: 'NaN' }, { externalRefs: '{}' }, { before: 1 }]) expect(() => taskCliUpdate(raw, undefined)).toThrow();
});
