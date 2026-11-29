ALTER TABLE tenants ADD COLUMN next_epic_number integer NOT NULL DEFAULT 1 CHECK (next_epic_number > 0);
--> statement-breakpoint
CREATE TABLE epics (
 id uuid PRIMARY KEY, tenant_id text NOT NULL CONSTRAINT epics_tenant_id_tenants_id_fk REFERENCES tenants(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL, ref_number integer NOT NULL CHECK (ref_number > 0),
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120), description text NOT NULL DEFAULT '' CHECK (octet_length(description) <= 32768),
 state text NOT NULL CHECK (state IN ('planned','active','completed','cancelled')),
 owner_actor_id uuid, start_on date, target_on date, color text NOT NULL,
 rank text COLLATE "C" NOT NULL CHECK (rank ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
 started_at timestamptz, completed_at timestamptz, cancelled_at timestamptz,
 created_by_actor_id uuid NOT NULL, updated_by_actor_id uuid NOT NULL,
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, deleted_at timestamptz, deletion_id uuid, version integer NOT NULL DEFAULT 1 CHECK (version > 0),
 CONSTRAINT epics_dates_check CHECK (start_on IS NULL OR target_on IS NULL OR target_on >= start_on),
 CONSTRAINT epics_deletion_check CHECK (deletion_id IS NULL OR deleted_at IS NOT NULL),
 UNIQUE(tenant_id, id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX epics_live_ref_uidx ON epics(tenant_id, ref_number) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX epics_live_rank_uidx ON epics(tenant_id, rank) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX epics_trash_idx ON epics(tenant_id, deleted_at, id) WHERE deleted_at IS NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN epic_id uuid CONSTRAINT tasks_epic_id_epics_id_fk REFERENCES epics(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN epic_link_seq bigint;
--> statement-breakpoint
CREATE INDEX tasks_live_epic_idx ON tasks(tenant_id, epic_id) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE TABLE epic_detachments (
 tenant_id text NOT NULL CONSTRAINT epic_detachments_tenant_id_tenants_id_fk REFERENCES tenants(id) ON DELETE CASCADE,
 epic_id uuid NOT NULL CONSTRAINT epic_detachments_epic_id_epics_id_fk REFERENCES epics(id) ON DELETE CASCADE,
 group_id uuid NOT NULL,
 task_id uuid NOT NULL CONSTRAINT epic_detachments_task_id_tasks_id_fk REFERENCES tasks(id) ON DELETE CASCADE,
 link_seq bigint NOT NULL,
 PRIMARY KEY (group_id, task_id)
);
--> statement-breakpoint
CREATE INDEX epic_detachments_epic_idx ON epic_detachments(tenant_id, epic_id, group_id);
--> statement-breakpoint
ALTER TABLE audit_events ADD COLUMN cause_event_id uuid;
