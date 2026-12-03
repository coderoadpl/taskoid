ALTER TABLE actors DROP CONSTRAINT actors_kind_check;
--> statement-breakpoint
ALTER TABLE actors ADD CONSTRAINT actors_kind_check CHECK (
  (kind = 'human' AND user_id IS NOT NULL AND agent_kind IS NULL AND host_label IS NULL)
  OR (kind = 'agent' AND user_id IS NULL AND agent_kind IN ('claude-code', 't3-code', 'codex', 'antigravity', 'other') AND agent_kind IS NOT NULL AND host_label IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX actors_agent_host_uidx ON actors (tenant_id, agent_kind, host_label) WHERE kind = 'agent';
