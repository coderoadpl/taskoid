import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { runProbe } from '../config-regression/probe-process.js';

it('generates the workspace schema through the pinned migration tool and TypeScript resolver', async () => {
  const output = mkdtempSync(join(tmpdir(), 'taskoid-db-generate-'));
  try {
    const result = await runProbe('pnpm', [
      'run', 'db:generate',
      '--schema', './server/adapters/db/schema.ts',
      '--dialect', 'postgresql',
      '--out', output,
    ], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8', timeout: 30_000 });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const migration = readdirSync(output).find((name) => name.endsWith('.sql'));
    expect(migration).toBeDefined();
    if (!migration) throw new Error('Migration was not generated');
    const sql = readFileSync(join(output, migration), 'utf8');
    expect(sql).toContain('CREATE TABLE "tasks"');
    expect(sql).toContain('CONSTRAINT "tasks_estimate_check" CHECK ("tasks"."estimate" IS NULL OR ("tasks"."estimate" >= 0 AND "tasks"."estimate" <= 1000000))');
    expect(sql).toContain('"tasks_tenant_id_tenants_id_fk"');
    expect(sql).toContain('"id" uuid PRIMARY KEY NOT NULL');
    expect(sql).toContain('"created_at" timestamp with time zone NOT NULL');
    expect(sql).toContain('CREATE INDEX "tasks_tenantId_createdAt_id_idx" ON "tasks" USING btree ("tenant_id","created_at","id")');
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}, 35_000);
