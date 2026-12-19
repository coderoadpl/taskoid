import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AuditReadAccess } from '#core/index.js';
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

const access = (overrides: Partial<AuditReadAccess> = {}): AuditReadAccess => ({
  projectIds: undefined, taskProjectIds: undefined, commentProjectIds: undefined, workLogs: null, includeSensitive: true, ...overrides,
});

describe('imported comment audit visibility', () => {
  it('lists imported comments only through the comment guard and hides sensitive projects without sensitive:read', async () => {
    const hidden = neon({}, []);
    await createAuditRepository(hidden.db).list('tenant', '0', 10, access({ commentProjectIds: ['p1'], includeSensitive: false }));
    const restricted = hidden.sent();
    expect(restricted.params).toContain('task.imported_audit');
    expect(restricted.params).toContain('normal');
    expect(restricted.query).toMatch(/"projects"\."sensitivity" = \$\d+/u);
    expect(restricted.query).toContain("p.sensitivity = 'normal'");

    const sensitive = neon({}, []);
    await createAuditRepository(sensitive.db).list('tenant', '0', 10, access());
    expect(sensitive.sent().params).toContain('task.imported_audit');
    expect(sensitive.sent().query).not.toMatch(/"projects"\."sensitivity" = \$\d+/u);
    expect(sensitive.sent().query).not.toContain("p.sensitivity = 'normal'");

    const noComments = neon({}, []);
    await createAuditRepository(noComments.db).list('tenant', '0', 10, access({ commentProjectIds: [] }));
    expect(noComments.sent().params).not.toContain('task.imported_audit');
    expect(noComments.sent().query).toContain('"audit_events"."entity_type" <> $');
  });
});

describe('task, project and plain comment audit visibility', () => {
  it('leaves an unrestricted reader with sensitive:read unfiltered by task or project', async () => {
    const { db, sent } = neon({}, []);
    await createAuditRepository(db).list('tenant', '0', 10, access());
    expect(sent().params).not.toContain('task');
    expect(sent().params).not.toContain('project');
  });

  it('routes task, project and plain comment events through the listed projects and the sensitivity guard', async () => {
    const { db, sent } = neon({}, []);
    await createAuditRepository(db).list('tenant', '0', 10, access({ projectIds: ['p1'], taskProjectIds: ['p1'], commentProjectIds: ['p1'], includeSensitive: false }));
    const { query, params } = sent();
    expect(params).toEqual(expect.arrayContaining(['task', 'project', 'comment', 'p1', 'normal']));
    expect(params.filter((param) => param === 'normal')).toHaveLength(4);
    expect(params.filter((param) => param === 'p1')).toHaveLength(10);
    expect(query).toMatch(/"audit_events"\."entity_type" <> \$\d+ or exists \(select "tasks"\."id"/u);
    expect(query).toMatch(/"audit_events"\."entity_type" <> \$\d+ or exists \(select "id" from "projects"/u);
  });

  it('applies the sensitivity guard alone when every project is readable without sensitive:read', async () => {
    const { db, sent } = neon({}, []);
    await createAuditRepository(db).list('tenant', '0', 10, access({ includeSensitive: false }));
    expect(sent().params.filter((param) => param === 'normal')).toHaveLength(4);
    expect(sent().params).toEqual(expect.arrayContaining(['task', 'project']));
  });

  it('hides every task and project event when no project is readable', async () => {
    const { db, sent } = neon({}, []);
    await createAuditRepository(db).list('tenant', '0', 10, access({ projectIds: [], taskProjectIds: [], commentProjectIds: [] }));
    const { query, params } = sent();
    expect(params).toEqual(expect.arrayContaining(['task', 'project', 'comment']));
    expect(query).not.toMatch(/exists \(select "(?:tasks|comments)"\."id"/u);
    expect(query).not.toMatch(/exists \(select "id" from "projects"/u);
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
    await createAuditRepository(wide.db).list('tenant', '0', 10, access());
    expect(wide.sent().query).not.toContain('task_relations');
    expect(wide.sent().params).not.toContain('epic');
  });

  it('keeps only workspace-level entities for a token with no listed project', async () => {
    const none = neon({}, []);
    await createAuditRepository(none.db).list('tenant', '0', 10, access({ projectIds: [], taskProjectIds: [], commentProjectIds: [], includeSensitive: false }));
    const { query, params } = none.sent();
    expect(params).toEqual(expect.arrayContaining(['label', 'workspace', 'actor', 'epic']));
    expect(query).not.toContain('task_relations');
  });

  it('scopes project, task, status, section and relation events to the listed projects', async () => {
    const listed = neon({}, []);
    await createAuditRepository(listed.db).list('tenant', '0', 10, access({ projectIds: ['p1'], taskProjectIds: ['p1'], commentProjectIds: ['p1'], includeSensitive: false }));
    const { query, params } = listed.sent();
    expect(params).toEqual(expect.arrayContaining(['project', 'task', 'status', 'section', 'task_relation', 'p1']));
    expect(params).not.toContain('epic_batch');
    expect(query).toContain('task_relations');
    expect(query).toMatch(/"statuses"\."project_id" in \(\$\d+\)/u);
    expect(query).toMatch(/"sections"\."project_id" in \(\$\d+\)/u);
    expect(query).toContain("hc.value ->> 'field' = 'projectId'");
  });
});
