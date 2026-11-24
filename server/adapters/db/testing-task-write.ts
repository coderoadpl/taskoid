import { sql } from 'drizzle-orm';
import type { taskWrite } from '#core/testing/write.js';
import { applyWrite } from './write-pipeline.js';
import type { Db } from './client.js';
export const applyTestTask = (db: Db, plan: ReturnType<typeof taskWrite>) => applyWrite(db, plan, sql`
 INSERT INTO tasks(id,tenant_id,title,created_by,created_at)
 SELECT r.id::uuid, ${plan.tenantId}, r.title, r."createdBy", r."createdAt"::timestamptz
 FROM jsonb_to_recordset(${JSON.stringify(plan.rows)}::jsonb) AS r(id text,title text,"createdBy" text,"createdAt" text), eligible RETURNING id
`);
