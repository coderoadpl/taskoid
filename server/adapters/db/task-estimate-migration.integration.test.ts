import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';
import { TASK_ESTIMATE_MAX } from '@taskoid/domain';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const database = `taskoid_0029_${randomUUID().replaceAll('-', '')}`;
const url = new URL(base);
url.pathname = `/${database}`;
const admin = new pg.Pool({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const target = '0029_bound_task_estimates';
let created = false;

const replay = async (tag: string) => {
  const migration = await readFile(`server/drizzle/${tag}.sql`, 'utf8');
  for (const statement of migration.split('--> statement-breakpoint')) await pool.query(statement);
};

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${database}`);
  created = true;
  const journal = z.object({ entries: z.array(z.object({ tag: z.string() })) }).parse(
    JSON.parse(await readFile('server/drizzle/meta/_journal.json', 'utf8')),
  );
  const tags = journal.entries.map(({ tag }) => tag);
  const index = tags.indexOf(target);
  expect(tags[index - 1]).toBe('0028_work_logs_api');
  for (const tag of tags.slice(0, index)) await replay(tag);
  await pool.query(`INSERT INTO tenants (id, slug, name, created_at) VALUES ('estimates', 'estimates', 'Estimates', now())`);
}, 30_000);

afterAll(async () => {
  try {
    await pool.end();
    if (created) await admin.query(`DROP DATABASE ${database}`);
  } finally {
    await admin.end();
  }
});

const insertTask = async (estimate: number | null) => {
  const id = randomUUID();
  await pool.query(`INSERT INTO tasks (id, tenant_id, title, created_by, created_at, estimate)
    VALUES ($1, 'estimates', 'Task', 'writer', now(), $2)`, [id, estimate]);
  return id;
};

const readEstimates = async () => {
  const result = await pool.query(`SELECT id, estimate FROM tasks WHERE tenant_id = 'estimates'`);
  const rows = z.array(z.object({ id: z.uuid(), estimate: z.number().nullable() })).parse(result.rows);
  return new Map(rows.map(({ id, estimate }) => [id, estimate]));
};

it('clears only invalid legacy task estimates and enforces the same bounds on both migration runs', async () => {
  const invalid = [1e308, TASK_ESTIMATE_MAX + 1, -5, Infinity, -Infinity, NaN];
  const expected = new Map<string, number | null>();
  for (const estimate of invalid) expected.set(await insertTask(estimate), null);
  const zeroId = await insertTask(0);
  expected.set(zeroId, 0);
  for (const estimate of [TASK_ESTIMATE_MAX, null]) expected.set(await insertTask(estimate), estimate);

  const violation = { code: '23514', constraint: 'tasks_estimate_check' };
  for (let run = 0; run < 2; run += 1) {
    await replay(target);
    expect(await readEstimates()).toEqual(expected);
    for (const estimate of invalid) {
      await expect(insertTask(estimate)).rejects.toMatchObject(violation);
      await expect(pool.query('UPDATE tasks SET estimate = $1 WHERE id = $2', [estimate, zeroId])).rejects.toMatchObject(violation);
    }
  }
});
