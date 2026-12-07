import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createAuditRepository } from './audit-repository.js';
import { createChangeFeed } from './change-feed-repository.js';
import { createDb } from './client.js';

const requestSchema = z.object({ query: z.string(), params: z.array(z.unknown()) });

const neon = (fields: Record<string, number>, rows: (string | null)[][]) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
    fields: Object.entries(fields).map(([name, dataTypeID]) => ({ name, dataTypeID })), rows,
  }));
  vi.stubGlobal('fetch', fetch);
  const sent = () => requestSchema.parse(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)));
  return { db: createDb('neon-http', 'postgresql://audit:fixture@audit.invalid/audit'), sent };
};

afterEach(() => vi.unstubAllGlobals());

describe('imported comment audit visibility', () => {
  it('lists imported comments only through the comment guard and hides sensitive projects without sensitive:read', async () => {
    const hidden = neon({}, []);
    await createAuditRepository(hidden.db).list('tenant', '0', 10, ['p1'], null, false);
    const restricted = hidden.sent();
    expect(restricted.params).toContain('task.imported_audit');
    expect(restricted.params).toContain('normal');
    expect(restricted.query).toMatch(/"projects"\."sensitivity" = \$\d+/u);

    const sensitive = neon({}, []);
    await createAuditRepository(sensitive.db).list('tenant', '0', 10, undefined, null, true);
    expect(sensitive.sent().params).toContain('task.imported_audit');
    expect(sensitive.sent().query).not.toMatch(/"projects"\."sensitivity" = \$\d+/u);

    const noComments = neon({}, []);
    await createAuditRepository(noComments.db).list('tenant', '0', 10, [], null, true);
    expect(noComments.sent().params).not.toContain('task.imported_audit');
    expect(noComments.sent().query).toContain('"audit_events"."entity_type" <> $');
  });
});

describe('change feed retention', () => {
  it('ignores backdated import events when deciding whether a cursor expired', async () => {
    const { db, sent } = neon({ head: 25, expired: 16, events: 3802 }, [['9', 'f', '[]']]);
    expect(await createChangeFeed(db).replay('tenant', '0', 2, '2026-09-04T10:00:00.000Z')).toEqual({ head: '9', expired: false, rows: [] });
    expect(sent().query).toMatch(/at < \$\d+::timestamptz AND source <> 'import'/u);
  });
});
