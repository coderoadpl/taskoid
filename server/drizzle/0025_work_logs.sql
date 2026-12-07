CREATE TABLE IF NOT EXISTS work_logs (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id uuid,
  agent_kind text NOT NULL,
  state text NOT NULL,
  native_session_id text NOT NULL,
  native_thread_id text,
  t3_environment_id text,
  t3_thread_id text,
  host text NOT NULL,
  started_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL,
  CONSTRAINT work_logs_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT work_logs_project_fk FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT work_logs_kind_check CHECK (agent_kind IN ('claude-code', 'codex', 't3-code', 'antigravity', 'other')),
  CONSTRAINT work_logs_state_check CHECK (state IN ('active', 'idle', 'waiting', 'interrupted', 'failed', 'ended')),
  CONSTRAINT work_logs_identity_check CHECK (length(host) BETWEEN 1 AND 512 AND length(native_session_id) BETWEEN 1 AND 512
    AND (native_thread_id IS NULL OR length(native_thread_id) BETWEEN 1 AND 512)
    AND (t3_environment_id IS NULL OR length(t3_environment_id) BETWEEN 1 AND 512)
    AND (t3_thread_id IS NULL OR length(t3_thread_id) BETWEEN 1 AND 512))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS work_logs_tenant_started_at_idx ON work_logs (tenant_id, started_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS worklog_tasks (
  tenant_id text NOT NULL,
  work_log_id uuid NOT NULL,
  task_id uuid NOT NULL,
  relation text NOT NULL DEFAULT 'primary',
  PRIMARY KEY (work_log_id, task_id),
  CONSTRAINT worklog_tasks_log_fk FOREIGN KEY (tenant_id, work_log_id) REFERENCES work_logs (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT worklog_tasks_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT worklog_tasks_relation_check CHECK (relation IN ('primary', 'supporting', 'review'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS worklog_tasks_task_idx ON worklog_tasks (tenant_id, task_id);
