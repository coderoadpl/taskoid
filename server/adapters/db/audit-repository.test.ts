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
    await createAuditRepository(hidden.db).list('tenant', '0', 10, ['p1'], null, false, null);
    const restricted = hidden.sent();
    expect(restricted.params).toContain('task.imported_audit');
    expect(restricted.params).toContain('normal');
    expect(restricted.query).toMatch(/"projects"\."sensitivity" = \$\d+/u);
    expect(restricted.query).toContain("p.sensitivity = 'normal'");

    const sensitive = neon({}, []);
    await createAuditRepository(sensitive.db).list('tenant', '0', 10, undefined, null, true, null);
    expect(sensitive.sent().params).toContain('task.imported_audit');
    expect(sensitive.sent().query).not.toMatch(/"projects"\."sensitivity" = \$\d+/u);
    expect(sensitive.sent().query).not.toContain("p.sensitivity = 'normal'");

    const noComments = neon({}, []);
    await createAuditRepository(noComments.db).list('tenant', '0', 10, [], null, true, null);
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

describe('listed project audit visibility', () => {
  it('leaves workspace-wide readers without a project predicate', async () => {
    const wide = neon({}, []);
    await createAuditRepository(wide.db).list('tenant', '0', 10, undefined, null, true, null);
    expect(wide.sent().query).not.toContain('task_relations');
    expect(wide.sent().params).not.toContain('epic');
  });

  it('keeps only workspace-level entities for a token with no listed project', async () => {
    const none = neon({}, []);
    await createAuditRepository(none.db).list('tenant', '0', 10, [], null, false, []);
    const { query, params } = none.sent();
    expect(params).toEqual(expect.arrayContaining(['label', 'workspace', 'actor', 'epic']));
    expect(params).not.toContain('task');
    expect(query).not.toContain('task_relations');
  });

  it('scopes project, task, status, section and relation events to the listed projects', async () => {
    const listed = neon({}, []);
    await createAuditRepository(listed.db).list('tenant', '0', 10, ['p1'], null, false, ['p1']);
    const { query, params } = listed.sent();
    expect(params).toEqual(expect.arrayContaining(['project', 'task', 'status', 'section', 'task_relation', 'p1']));
    expect(params).not.toContain('epic_batch');
    expect(query).toContain('task_relations');
    expect(query).toMatch(/"statuses"\."project_id" in \(\$\d+\)/u);
    expect(query).toMatch(/"sections"\."project_id" in \(\$\d+\)/u);
    expect(query).toContain("hc.value ->> 'field' = 'projectId'");
  });
});
