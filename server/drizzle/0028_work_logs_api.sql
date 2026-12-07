ALTER TABLE work_logs
  ADD COLUMN IF NOT EXISTS actor_id uuid,
  ADD COLUMN IF NOT EXISTS token_id text,
  ADD COLUMN IF NOT EXISTS installation_id uuid,
  ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS root_session_id text,
  ADD COLUMN IF NOT EXISTS forked_from_thread_id text,
  ADD COLUMN IF NOT EXISTS agent_id text,
  ADD COLUMN IF NOT EXISTS agent_type text,
  ADD COLUMN IF NOT EXISTS parent_work_log_id uuid,
  ADD COLUMN IF NOT EXISTS thread_url text,
  ADD COLUMN IF NOT EXISTS cwd text,
  ADD COLUMN IF NOT EXISTS repo_root text,
  ADD COLUMN IF NOT EXISTS repository_url text,
  ADD COLUMN IF NOT EXISTS git_branch text,
  ADD COLUMN IF NOT EXISTS commit_sha text,
  ADD COLUMN IF NOT EXISTS worktree_path text,
  ADD COLUMN IF NOT EXISTS resume jsonb,
  ADD COLUMN IF NOT EXISTS model_requested text,
  ADD COLUMN IF NOT EXISTS model_served text,
  ADD COLUMN IF NOT EXISTS title text,
  ADD COLUMN IF NOT EXISTS summary text,
  ADD COLUMN IF NOT EXISTS artifacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS evidence_level text NOT NULL DEFAULT 'client-reported',
  ADD COLUMN IF NOT EXISTS ended_at timestamptz,
  ADD COLUMN IF NOT EXISTS local_sequence bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE work_logs
  DROP CONSTRAINT IF EXISTS work_logs_parent_fk,
  ADD CONSTRAINT work_logs_parent_fk FOREIGN KEY (tenant_id, parent_work_log_id) REFERENCES work_logs (tenant_id, id) ON DELETE SET NULL (parent_work_log_id);
--> statement-breakpoint
ALTER TABLE work_logs
  DROP CONSTRAINT IF EXISTS work_logs_evidence_level_check,
  ADD CONSTRAINT work_logs_evidence_level_check CHECK (evidence_level IN ('client-reported', 'connector-observed'));
--> statement-breakpoint
ALTER TABLE work_logs
  DROP CONSTRAINT IF EXISTS work_logs_api_fields_check,
  ADD CONSTRAINT work_logs_api_fields_check CHECK (
    (title IS NULL OR length(title) BETWEEN 1 AND 200)
    AND (summary IS NULL OR octet_length(summary) <= 4096)
    AND local_sequence >= 0 AND version >= 1
    AND (resume IS NULL OR jsonb_typeof(resume) = 'object')
    AND jsonb_typeof(artifacts) = 'array'
    AND (token_id IS NULL OR length(token_id) BETWEEN 1 AND 512)
    AND (provider IS NULL OR length(provider) BETWEEN 1 AND 512)
    AND (root_session_id IS NULL OR length(root_session_id) BETWEEN 1 AND 512)
    AND (forked_from_thread_id IS NULL OR length(forked_from_thread_id) BETWEEN 1 AND 512)
    AND (agent_id IS NULL OR length(agent_id) BETWEEN 1 AND 512)
    AND (agent_type IS NULL OR length(agent_type) BETWEEN 1 AND 512)
    AND (thread_url IS NULL OR length(thread_url) BETWEEN 1 AND 2048)
    AND (cwd IS NULL OR length(cwd) BETWEEN 1 AND 4096)
    AND (repo_root IS NULL OR length(repo_root) BETWEEN 1 AND 4096)
    AND (repository_url IS NULL OR length(repository_url) BETWEEN 1 AND 2048)
    AND (git_branch IS NULL OR length(git_branch) BETWEEN 1 AND 512)
    AND (commit_sha IS NULL OR length(commit_sha) BETWEEN 1 AND 128)
    AND (worktree_path IS NULL OR length(worktree_path) BETWEEN 1 AND 4096)
    AND (model_requested IS NULL OR length(model_requested) BETWEEN 1 AND 200)
    AND (model_served IS NULL OR length(model_served) BETWEEN 1 AND 200)
    AND (parent_work_log_id IS NULL OR parent_work_log_id <> id)
  );
--> statement-breakpoint
WITH ranked AS (
  SELECT id, agent_id, row_number() OVER (
    PARTITION BY tenant_id, coalesce(installation_id::text, ''), agent_kind, coalesce(native_thread_id, native_session_id), coalesce(agent_id, '')
    ORDER BY last_activity_at DESC, started_at DESC, id DESC
  ) AS rn
  FROM work_logs
)
UPDATE work_logs w
SET agent_id = CASE
  WHEN ranked.agent_id IS NULL THEN 'legacy-' || ranked.id::text
  ELSE left(ranked.agent_id, 460) || '-legacy-' || ranked.id::text
END
FROM ranked
WHERE w.id = ranked.id AND ranked.rn > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS work_logs_session_identity_uidx ON work_logs (
  tenant_id, coalesce(installation_id::text, ''), agent_kind, coalesce(native_thread_id, native_session_id), coalesce(agent_id, '')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS work_logs_tenant_parent_idx ON work_logs (tenant_id, parent_work_log_id) WHERE parent_work_log_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS work_log_events (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  work_log_id uuid NOT NULL,
  event_name text NOT NULL,
  source_event_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT work_log_events_log_fk FOREIGN KEY (tenant_id, work_log_id) REFERENCES work_logs (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT work_log_events_source_key UNIQUE (tenant_id, work_log_id, source_event_id),
  CONSTRAINT work_log_events_fields_check CHECK (
    length(event_name) BETWEEN 1 AND 64 AND length(source_event_id) BETWEEN 1 AND 200 AND jsonb_typeof(data) = 'object'
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS work_log_events_log_occurred_idx ON work_log_events (tenant_id, work_log_id, occurred_at);
