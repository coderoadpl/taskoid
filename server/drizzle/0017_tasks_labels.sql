ALTER TABLE tasks ADD COLUMN workspace_id uuid;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN project_id uuid;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN status_id uuid;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN status_category text;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN section_id uuid;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN ref text;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN description text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN priority integer NOT NULL DEFAULT 4;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN label_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN due jsonb;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN deadline jsonb;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN start jsonb;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN duration_minutes integer;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN estimate double precision;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN blocked boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN blocked_reason text;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN assignee_actor_id uuid;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN external_refs jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN rank text COLLATE "C";
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN created_by_actor_id uuid;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN updated_by_actor_id uuid;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN updated_at timestamptz;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN deleted_at timestamptz;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN completed_at timestamptz;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN cancelled_at timestamptz;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN version integer NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE TABLE labels (
 id uuid PRIMARY KEY, tenant_id text NOT NULL CONSTRAINT labels_tenant_id_tenants_id_fk REFERENCES tenants(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 60), color text NOT NULL,
 rank text COLLATE "C" NOT NULL CHECK(rank ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
 UNIQUE(tenant_id, id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX labels_live_name_uidx ON labels(tenant_id, lower(name)) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX labels_live_rank_uidx ON labels(tenant_id, rank) WHERE deleted_at IS NULL;
--> statement-breakpoint
INSERT INTO actors(id, tenant_id, kind, display_name, user_id)
SELECT taskoid_uuid_v7(), tenant_id, 'human', created_by, created_by FROM tasks GROUP BY tenant_id, created_by
ON CONFLICT (tenant_id,user_id) WHERE kind = 'human' DO NOTHING;
--> statement-breakpoint
WITH ordered AS (
 SELECT t.id, w.public_id, p.id AS project, s.id AS status, s.category,
 a.id AS actor, row_number() OVER(PARTITION BY t.tenant_id ORDER BY t.created_at,t.id) AS n
 FROM tasks t JOIN tenants w ON w.id=t.tenant_id JOIN projects p ON p.tenant_id=t.tenant_id AND p.is_inbox AND p.deleted_at IS NULL
 JOIN statuses s ON s.project_id=p.id AND s.is_default AND s.deleted_at IS NULL AND s.archived_at IS NULL
 JOIN actors a ON a.tenant_id=t.tenant_id AND a.user_id=t.created_by AND a.kind='human'
) UPDATE tasks t SET workspace_id=o.public_id, project_id=o.project, status_id=o.status, status_category=o.category,
 ref='INB-'||o.n, rank='V'||lpad(o.n::text,20,'0')||'V', created_by_actor_id=o.actor,updated_by_actor_id=o.actor,updated_at=t.created_at,
 completed_at=CASE WHEN o.category='completed' THEN t.created_at END, cancelled_at=CASE WHEN o.category='cancelled' THEN t.created_at END
FROM ordered o WHERE t.id=o.id;
--> statement-breakpoint
UPDATE projects p SET next_ref_number = (SELECT count(*)+1 FROM tasks t WHERE t.project_id=p.id) WHERE is_inbox;
--> statement-breakpoint
CREATE FUNCTION taskoid_legacy_task_defaults() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p projects%ROWTYPE; s statuses%ROWTYPE; actor uuid;
BEGIN
 IF NEW.project_id IS NULL THEN
  UPDATE tenants SET catalog_version=catalog_version+1 WHERE id=NEW.tenant_id;
  SELECT * INTO p FROM projects WHERE tenant_id=NEW.tenant_id AND is_inbox AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task workspace needs an Inbox'; END IF;
  UPDATE projects SET next_ref_number=next_ref_number+1 WHERE id=p.id;
  SELECT * INTO s FROM statuses WHERE project_id=p.id AND is_default AND deleted_at IS NULL AND archived_at IS NULL;
  INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES(taskoid_uuid_v7(),NEW.tenant_id,'human',NEW.created_by,NEW.created_by)
  ON CONFLICT (tenant_id,user_id) WHERE kind='human' DO UPDATE SET user_id=EXCLUDED.user_id RETURNING id INTO actor;
  NEW.workspace_id := (SELECT public_id FROM tenants WHERE id=NEW.tenant_id);
  NEW.project_id:=p.id; NEW.status_id:=s.id; NEW.status_category:=s.category; NEW.ref:=p.key||'-'||p.next_ref_number;
  NEW.rank:=COALESCE((SELECT max(rank) FROM tasks WHERE project_id=p.id AND deleted_at IS NULL),'V')||'V';
  NEW.created_by_actor_id:=actor; NEW.updated_by_actor_id:=actor; NEW.updated_at:=NEW.created_at;
  NEW.completed_at:=CASE WHEN s.category='completed' THEN NEW.created_at END;
  NEW.cancelled_at:=CASE WHEN s.category='cancelled' THEN NEW.created_at END;
 END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER tasks_legacy_defaults BEFORE INSERT ON tasks FOR EACH ROW EXECUTE FUNCTION taskoid_legacy_task_defaults();
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN workspace_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN project_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN status_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN status_category SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN ref SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN description SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN priority SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN label_ids SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN blocked SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN external_refs SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN rank SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN created_by_actor_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN updated_by_actor_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN updated_at SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ALTER COLUMN version SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tasks ADD CONSTRAINT tasks_project_workspace_fk FOREIGN KEY(tenant_id,project_id) REFERENCES projects(tenant_id,id);
--> statement-breakpoint
CREATE UNIQUE INDEX tasks_live_ref_uidx ON tasks(tenant_id,ref) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX tasks_live_rank_uidx ON tasks(project_id,rank) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE TABLE task_external_refs (
 id uuid PRIMARY KEY DEFAULT taskoid_uuid_v7(),
 tenant_id text NOT NULL CONSTRAINT task_external_refs_tenant_id_tenants_id_fk REFERENCES tenants(id) ON DELETE CASCADE, source text NOT NULL, external_id text NOT NULL,
 task_id uuid NOT NULL CONSTRAINT task_external_refs_task_id_tasks_id_fk REFERENCES tasks(id) ON DELETE CASCADE, CONSTRAINT task_external_refs_tenant_source_id_key UNIQUE(tenant_id,source,external_id)
);
--> statement-breakpoint
ALTER TABLE tasks ADD CONSTRAINT tasks_fields_check CHECK (length(title) BETWEEN 1 AND 500 AND octet_length(description)<=32768 AND priority BETWEEN 1 AND 4 AND jsonb_array_length(label_ids)<=100 AND (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 100000) AND version>0 AND rank ~ '^[0-9A-Za-z]*[1-9A-Za-z]$');
