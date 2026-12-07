CREATE INDEX IF NOT EXISTS "audit_events_tenant_at_id_idx" ON "audit_events" USING btree ("tenant_id","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_logs_tenant_last_activity_id_idx" ON "work_logs" USING btree ("tenant_id","last_activity_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
DROP INDEX IF EXISTS "work_logs_tenant_last_activity_at_idx";
