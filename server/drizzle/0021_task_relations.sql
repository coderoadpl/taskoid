ALTER TABLE tasks ADD CONSTRAINT tasks_workspace_id_id_key UNIQUE (workspace_id, id);
--> statement-breakpoint
CREATE TABLE task_relations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  kind text NOT NULL,
  from_task_id uuid NOT NULL,
  to_task_id uuid NOT NULL,
  created_by_actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT task_relations_kind_check CHECK (kind IN ('blocks', 'relates_to', 'duplicate_of')),
  CONSTRAINT task_relations_endpoints_check CHECK (from_task_id <> to_task_id AND (kind <> 'relates_to' OR from_task_id < to_task_id)),
  CONSTRAINT task_relations_workspace_edge_key UNIQUE (workspace_id, kind, from_task_id, to_task_id),
  CONSTRAINT task_relations_from_task_fk FOREIGN KEY (workspace_id, from_task_id) REFERENCES tasks (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT task_relations_to_task_fk FOREIGN KEY (workspace_id, to_task_id) REFERENCES tasks (workspace_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX task_relations_from_idx ON task_relations (workspace_id, from_task_id);
--> statement-breakpoint
CREATE INDEX task_relations_to_idx ON task_relations (workspace_id, to_task_id);
