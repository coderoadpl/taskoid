SET CONSTRAINTS ALL IMMEDIATE;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN deletion_id uuid;
--> statement-breakpoint
ALTER TABLE tasks ADD CONSTRAINT tasks_deletion_check CHECK (deletion_id IS NULL OR deleted_at IS NOT NULL);
--> statement-breakpoint
CREATE INDEX tasks_deletion_idx ON tasks(tenant_id, deletion_id) WHERE deletion_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX tasks_trash_idx ON tasks(tenant_id, deleted_at, id) WHERE deleted_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX projects_trash_idx ON projects(tenant_id, deleted_at, id) WHERE deleted_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX labels_trash_idx ON labels(tenant_id, deleted_at, id) WHERE deleted_at IS NOT NULL;
--> statement-breakpoint
ALTER TABLE audit_events ADD COLUMN reverted_event_id uuid;
--> statement-breakpoint
CREATE INDEX audit_events_entity_idx ON audit_events(tenant_id, entity_id, seq);
--> statement-breakpoint
CREATE TABLE jobs (
 id uuid PRIMARY KEY DEFAULT taskoid_uuid_v7(),
 tenant_id text CONSTRAINT jobs_tenant_id_tenants_id_fk REFERENCES tenants(id) ON DELETE CASCADE,
 name text NOT NULL CHECK (name ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$' AND length(name) <= 100),
 payload jsonb NOT NULL DEFAULT '{}'::jsonb,
 dedupe_key text CHECK (dedupe_key IS NULL OR length(dedupe_key) BETWEEN 1 AND 255),
 state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','completed','dead')),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
 max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 100),
 run_at timestamptz NOT NULL DEFAULT now(),
 locked_until timestamptz,
 last_error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX jobs_dedupe_uidx ON jobs(dedupe_key) WHERE dedupe_key IS NOT NULL;
--> statement-breakpoint
CREATE INDEX jobs_due_idx ON jobs(run_at, id) WHERE state IN ('queued','running');
