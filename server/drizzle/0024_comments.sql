CREATE TABLE comments (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  task_id uuid NOT NULL,
  kind text NOT NULL,
  body text NOT NULL,
  author_actor_id uuid NOT NULL,
  created_at timestamptz(3) NOT NULL,
  edited_at timestamptz(3),
  deleted_at timestamptz(3),
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT comments_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT comments_fields_check CHECK (length(body) BETWEEN 1 AND 15000 AND kind IN ('note', 'question', 'answer', 'system') AND version > 0)
);
--> statement-breakpoint
CREATE INDEX comments_task_fk_idx ON comments (tenant_id, task_id);
--> statement-breakpoint
CREATE INDEX comments_live_task_page_idx ON comments (tenant_id, task_id, created_at, id) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX comments_deleted_page_idx ON comments (deleted_at, tenant_id, id) WHERE deleted_at IS NOT NULL;
