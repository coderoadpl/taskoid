CREATE INDEX IF NOT EXISTS work_logs_tenant_last_activity_at_idx ON work_logs (tenant_id, last_activity_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS work_logs_tenant_project_idx ON work_logs (tenant_id, project_id);
