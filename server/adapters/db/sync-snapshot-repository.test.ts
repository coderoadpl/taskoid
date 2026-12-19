import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChangeFeed } from './change-feed-repository.js';
import { createDb } from './client.js';
import { createSyncSnapshotReader } from './sync-snapshot-repository.js';

const neon = (fields: Record<string, number>, row: (string | null)[]) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
    fields: Object.entries(fields).map(([name, dataTypeID]) => ({ name, dataTypeID })), rows: [row],
  }));
  vi.stubGlobal('fetch', fetch);
  return { db: createDb('neon-http', 'postgresql://snapshot:fixture@snapshot.invalid/snapshot'), fetch };
};

afterEach(() => vi.unstubAllGlobals());

const collections = {
  projects: [], statuses: [], sections: [], labels: [], tasks: [], epics: [], comments: [], taskRelations: [], epicBuckets: [],
};
const everything = { projectIds: null, workspace: true, projects: true, statuses: true, sections: true, labels: true,
  tasks: true, epics: true, comments: true, sensitive: true };
const seq = '9007199254740993';
const oid = { text: 25, int4: 23, float8: 701, bool: 16, jsonb: 3802 };
const snapshotResponse = (items: Record<string, unknown[]>, withinBudget: boolean) => neon(
  { seq: oid.text, snapshotRows: oid.int4, snapshotBytes: oid.float8, withinBudget: oid.bool, workspace: oid.jsonb,
    ...Object.fromEntries(Object.keys(items).map((key) => [key, oid.jsonb])) },
  [seq, '3', '5120', withinBudget ? 't' : 'f', null, ...Object.values(items).map((list) => JSON.stringify(list))]);

describe('sync reads with the Neon HTTP driver', () => {
  it('decodes the cursor and JSONB collections from one query response', async () => {
    const { db, fetch } = snapshotResponse(collections, true);
    expect(await createSyncSnapshotReader(db).read('snapshot-fixture', everything)).toEqual({ seq, workspace: null, ...collections });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports the measured size instead of collections when the budget refuses', async () => {
    const { db, fetch } = snapshotResponse(Object.fromEntries(Object.keys(collections).map((key) => [key, []])), false);
    expect(await createSyncSnapshotReader(db, { maxRows: 2, maxBytes: 4096 }).read('snapshot-fixture', everything))
      .toEqual({ overBudget: { rows: 3, bytes: 5120, maxRows: 2, maxBytes: 4096 } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('decodes head, expiration and an empty replay page in one query response', async () => {
    const { db, fetch } = neon({ head: 25, expired: 16, events: 3802 }, ['9', 't', '[]']);
    expect(await createChangeFeed(db).replay('snapshot-fixture', '0', 2, '2026-09-04T10:00:00.000Z'))
      .toEqual({ head: '9', expired: true, rows: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
