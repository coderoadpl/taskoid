import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ADR-0005 (M1, US-019). Attachments and views are soft-deleted
 * aggregates too but have no repositories yet; add them to SOFT_DELETED when
 * they land. Honest limit: a regex scan over SQL text, not a query planner — a
 * read behind a variable table name escapes it and stays a review lever.
 */

const root = join(import.meta.dirname, '..');
const SOFT_DELETED = ['tasks', 'projects', 'labels', 'epics', 'comments'] as const;
const adaptersDir = join(root, 'server', 'adapters', 'db');
const migrationsDir = join(root, 'server', 'drizzle');

const READ = new RegExp(String.raw`\b(?:FROM|JOIN)\s+"?(${SOFT_DELETED.join('|')})"?(?![\w-])|\.from\((${SOFT_DELETED.join('|')})\)`, 'g');
const LIVENESS = /deleted_at"?\s+IS\s+(?:NOT\s+)?NULL|deleted_at\s*(?:<|>=)|is(?:Not)?Null\(\s*\w+\.deletedAt\s*\)/g;
const SQL_REFERENCE = new RegExp(String.raw`\b(?:FROM|JOIN)\s+"?(${SOFT_DELETED.join('|')})"?(?![\w-])(?:\s+(?:AS\s+)?(?!(?:WHERE|ON|JOIN|LEFT|RIGHT|INNER|CROSS|FULL|GROUP|ORDER|LIMIT|USING|UNION|AND|OR|SET|FOR|OFFSET|RETURNING)\b)([a-z_]\w*))?`, 'gi');
const WINDOW = 700;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const qualifiedLiveness = (qualifier: string) => new RegExp(String.raw`\b${escape(qualifier)}"?\."?deleted_at"?\s*(?:IS\s+(?:NOT\s+)?NULL|<|>=)`, 'i');
const UNQUALIFIED_LIVENESS = /(?<![.\w"])"?deleted_at"?\s*(?:IS\s+(?:NOT\s+)?NULL|<|>=)/i;

const statementEnd = (source: string, from: number, sqlRead: boolean) => {
  const end = source.indexOf(sqlRead ? '`' : ';', from);
  return end === -1 ? source.length : end;
};

const QUALIFIED_LIVENESS = /\b(\w+)"?\."?deleted_at"?\s*(?:IS\s+(?:NOT\s+)?NULL|<|>=)/gi;

const uncoveredReferences = (statement: string) => {
  const references = [...statement.matchAll(SQL_REFERENCE)].map(([, table = '', alias]) => ({ table, alias }));
  const aliases = new Set(references.flatMap(({ alias }) => alias ? [alias.toLowerCase()] : []));
  const derivedQualifier = [...statement.matchAll(QUALIFIED_LIVENESS)].some(([, qualifier = '']) => !aliases.has(qualifier.toLowerCase()) && !SOFT_DELETED.some((table) => table === qualifier.toLowerCase()));
  return references.flatMap(({ table, alias }) => {
    const covered = qualifiedLiveness(table).test(statement) || UNQUALIFIED_LIVENESS.test(statement)
      || (alias ? qualifiedLiveness(alias).test(statement) : derivedQualifier);
    return covered ? [] : [`${table}${alias ? ' ' + alias : ''}`];
  });
};

const unfilteredReads = (source: string): string[] => {
  const reads = [...source.matchAll(READ)].filter((match) => !/^JOIN/i.test(match[0]) && !/DELETE\s+$/.test(source.slice(Math.max(0, match.index - 10), match.index)));
  return reads.flatMap((match, i) => {
    const sqlRead = match[1] !== undefined;
    const end = Math.min(reads[i + 1]?.index ?? source.length, match.index + WINDOW, statementEnd(source, match.index, sqlRead));
    const statement = source.slice(match.index, end);
    const tables = [...statement.matchAll(READ)].length;
    const predicates = [...statement.matchAll(LIVENESS)].length;
    const uncovered = sqlRead ? uncoveredReferences(statement) : [];
    return predicates >= tables && uncovered.length === 0 ? [] : [`${match[1] ?? match[2]} @ line ${source.slice(0, match.index).split('\n').length}: ${statement.slice(0, 120).replace(/\s+/g, ' ')}`];
  });
};

const UNIQUE_INDEX = new RegExp(String.raw`CREATE\s+UNIQUE\s+INDEX\s+"?(\w+)"?\s+ON\s+"?(${SOFT_DELETED.join('|')})"?([^;]*)`, 'gi');
const IDENTITY = /^\s*(?:USING\s+btree\s*)?\(\s*"?tenant_id"?\s*,\s*"?id"?\s*\)\s*$/i;

const nonPartialNaturalKeys = (sql: string): string[] => sql.split(/-->\s*statement-breakpoint|;/).flatMap((statement) => {
  const problems: string[] = [];
  for (const match of statement.matchAll(UNIQUE_INDEX)) {
    const [, name, , rest = ''] = match;
    const [columns = '', predicate = ''] = rest.split(/\bWHERE\b/i);
    if (IDENTITY.test(columns)) continue;
    if (!/deleted_at"?\s+IS\s+NULL/i.test(predicate)) problems.push(`${name}: unique index without a deleted_at IS NULL predicate`);
  }
  const table = new RegExp(String.raw`CREATE\s+TABLE\s+"?(${SOFT_DELETED.join('|')})"?\s*\(([\s\S]*)\)`, 'i').exec(statement);
  for (const constraint of table?.[2]?.matchAll(/\bUNIQUE\s*\(([^)]*)\)/gi) ?? []) {
    if (!IDENTITY.test(`(${constraint[1] ?? ''})`)) problems.push(`${table?.[1]}: inline UNIQUE(${constraint[1]}) cannot be partial`);
  }
  for (const constraint of statement.matchAll(new RegExp(String.raw`ALTER\s+TABLE\s+"?(${SOFT_DELETED.join('|')})"?\s+ADD\s+CONSTRAINT\s+"?(\w+)"?\s+UNIQUE\s*\(([^)]*)\)`, 'gi'))) {
    if (!IDENTITY.test(`(${constraint[3] ?? ''})`)) problems.push(`${constraint[2]}: UNIQUE constraint cannot be partial`);
  }
  return problems;
});

const adapterSources = readdirSync(adaptersDir)
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !/(^|-)schema\.ts$/.test(file))
  .map((file) => ({ file, source: readFileSync(join(adaptersDir, file), 'utf8') }));
const migrations = readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort()
  .map((file) => ({ file, sql: readFileSync(join(migrationsDir, file), 'utf8') }));

describe('ADR-0005 soft-delete probe', () => {
  it('finds the reads of the soft-deleted repositories (guards against a vacuous scan)', () => {
    const files = new Set(adapterSources.filter(({ source }) => [...source.matchAll(READ)].length > 0).map(({ file }) => file));
    for (const file of ['tasks-repository.ts', 'projects-repository.ts', 'trash-repository.ts', 'workspace-repository.ts', 'epics-repository.ts', 'comments-repository.ts']) expect(files.has(file)).toBe(true);
    expect(adapterSources.reduce((count, { source }) => count + [...source.matchAll(READ)].length, 0)).toBeGreaterThan(30);
  });

  it('every read of a soft-deleted aggregate states its liveness, except the comment, work log and audit access lookups', () => {
    const unfiltered = adapterSources.flatMap(({ file, source }) =>
      unfilteredReads(source).map((problem) => `${file} ${problem.replace(/ @ line \d+:/, ':')}`));
    // Restore and audit revert resolve the parent and before-state from the same trashed comment row;
    // a work log keeps its project's sensitivity after that project is trashed, and a task's audit history keeps
    // the sensitivity of every project the task was ever in after the task or project is trashed, so those checks fail closed.
    // Audit history outlives a trashed task or project, so its access checks authorize the entity either way.
    expect(unfiltered).toEqual([
      'audit-repository.ts tasks: FROM tasks t WHERE t.tenant_id = ${tenantId} AND t.id = ${taskEntityUuid} UNION SELECT ${publicUuid(sql',
      'audit-repository.ts tasks: FROM tasks t WHERE t.tenant_id = ${tenantId} AND t.id IN (SELECT c.task_id ',
      'audit-repository.ts comments: FROM comments c WHERE c.tenant_id = ${tenantId} AND c.id = ${commentEntityUuid}) UNION SELECT t.project_id ',
      'audit-repository.ts tasks: FROM tasks t WHERE t.tenant_id = ${tenantId} AND t.id IN (SELECT ${publicUuid(sql',
      'audit-repository.ts projects: FROM projects p WHERE p.tenant_id = ${tenantId} AND p.id = candidate.id AND p.sensitivity = \'normal\')))',
      'audit-repository.ts projects: FROM projects p WHERE p.tenant_id = ${tenantId} AND p.id = c.project AND p.sensitivity = \'normal\')',
      'audit-repository.ts tasks: .from(tasks) .innerJoin(projects, and(eq(projects.tenantId, tasks.tenantId), eq(projects.id, tasks.projectId))) ',
      'audit-repository.ts projects: .from(projects) .where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectEntityUuid), entityInProjects',
      'comment-storage.ts comments: FROM comments WHERE tenant_id = ${tenantId} AND id = ${id ?? null}::uuid)',
      'comment-storage.ts comments: FROM comments WHERE tenant_id = ${tenantId} AND id = ${id ?? null}::uuid) AS comment',
      'work-logs-repository.ts tasks: FROM tasks t JOIN projects p ON p.tenant_id = t.tenant_id AND p.id = t.project_id WHERE t.tenant_id = ${tenantId} AN',
      'work-logs-repository.ts projects: .from(projects) .where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId))).limit(1)',
    ]);
  });

  it('fails on a planted unfiltered read and ignores deletes', () => {
    expect(unfilteredReads('db.select().from(tasks).where(eq(tasks.tenantId, tenantId))')).toHaveLength(1);
    expect(unfilteredReads('sql`SELECT * FROM labels WHERE tenant_id = ${tenantId}`')).toHaveLength(1);
    expect(unfilteredReads('db.select().from(comments).where(eq(comments.tenantId, tenantId))')).toHaveLength(1);
    expect(unfilteredReads('db.select().from(comments).where(and(eq(comments.tenantId, tenantId), isNull(comments.deletedAt)))')).toEqual([]);
    expect(unfilteredReads('sql`SELECT 1 FROM projects p JOIN tasks t ON t.project_id = p.id WHERE p.deleted_at IS NULL`')).toHaveLength(1);
    expect(unfilteredReads('db.select().from(projects).where(and(eq(projects.id, id), isNull(projects.deletedAt)))')).toEqual([]);
    expect(unfilteredReads('sql`DELETE FROM tasks WHERE id = ${id}`')).toEqual([]);
    expect(unfilteredReads('sql`SELECT id FROM tasks WHERE deleted_at IS NOT NULL`')).toEqual([]);
  });

  it('fails when a later statement or another alias would mask an unfiltered read', () => {
    expect(unfilteredReads('sql`SELECT * FROM labels WHERE tenant_id = ${tenantId}`; await db.execute(sql`UPDATE statuses SET x = 1 WHERE deleted_at IS NULL`)')).toHaveLength(1);
    expect(unfilteredReads('sql`SELECT 1 FROM projects p JOIN tasks t ON t.project_id = p.id WHERE p.deleted_at IS NULL AND p.deleted_at IS NULL`')).toHaveLength(1);
    expect(unfilteredReads('sql`SELECT 1 FROM projects p JOIN tasks t ON t.project_id = p.id WHERE p.deleted_at IS NULL AND t.deleted_at IS NULL`')).toEqual([]);
    expect(unfilteredReads('sql`SELECT 1 FROM tasks WHERE tasks.deleted_at IS NULL`')).toEqual([]);
  });

  it('every natural-key unique index on the soft-deleted tables is partial on deleted_at IS NULL', () => {
    const indexes = migrations.flatMap(({ sql }) => [...sql.matchAll(UNIQUE_INDEX)].map((match) => match[1]));
    for (const name of ['tasks_live_ref_uidx', 'tasks_live_rank_uidx', 'labels_live_name_uidx', 'labels_live_rank_uidx', 'projects_tenant_key_uidx', 'projects_live_inbox_uidx', 'epics_live_ref_uidx', 'epics_live_rank_uidx']) expect(indexes).toContain(name);
    expect(migrations.flatMap(({ file, sql }) => nonPartialNaturalKeys(sql).map((problem) => `${file} ${problem}`))).toEqual([]);
  });

  it('fails on a planted full unique index or inline unique constraint', () => {
    expect(nonPartialNaturalKeys('CREATE UNIQUE INDEX tasks_ref_uidx ON tasks(tenant_id, ref);')).toEqual(['tasks_ref_uidx: unique index without a deleted_at IS NULL predicate']);
    expect(nonPartialNaturalKeys('CREATE UNIQUE INDEX "projects_key" ON "projects" USING btree ("tenant_id","key") WHERE "projects"."is_inbox";')).toHaveLength(1);
    expect(nonPartialNaturalKeys('CREATE TABLE labels (id uuid, tenant_id text, name text, UNIQUE(tenant_id, name));')).toHaveLength(1);
    expect(nonPartialNaturalKeys('ALTER TABLE tasks ADD CONSTRAINT tasks_ref_key UNIQUE(tenant_id, ref);')).toHaveLength(1);
    expect(nonPartialNaturalKeys('CREATE TABLE labels (id uuid, tenant_id text, UNIQUE(tenant_id, id));')).toEqual([]);
    expect(nonPartialNaturalKeys('CREATE UNIQUE INDEX "projects_tenant_id_uidx" ON "projects" USING btree ("tenant_id","id");')).toEqual([]);
  });
});
