CREATE OR REPLACE FUNCTION taskoid_check_status_set() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
  IF TG_TABLE_NAME = 'projects' THEN target := COALESCE(NEW.id, OLD.id);
  ELSE target := COALESCE(NEW.project_id, OLD.project_id); END IF;
  PERFORM id FROM projects WHERE id = target AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'projects' AND TG_OP = 'INSERT' AND NOT EXISTS (SELECT 1 FROM statuses WHERE project_id = target) THEN
    INSERT INTO statuses (id, tenant_id, project_id, name, category, rank, is_default)
    SELECT taskoid_uuid_v7(), p.tenant_id, p.id, d.name, d.category, d.rank, d.is_default
    FROM projects p CROSS JOIN (VALUES
      ('Backlog','backlog','V',false), ('Todo','unstarted','k',true), ('In progress','started','s',false),
      ('Review','started','w',false), ('Done','completed','y',false), ('Cancelled','cancelled','z',false)
    ) AS d(name,category,rank,is_default) WHERE p.id = target;
  END IF;
  IF (SELECT count(*) FROM statuses WHERE project_id = target AND is_default AND archived_at IS NULL AND deleted_at IS NULL) <> 1
     OR NOT EXISTS (SELECT 1 FROM statuses WHERE project_id = target AND category = 'completed' AND archived_at IS NULL AND deleted_at IS NULL)
     OR NOT EXISTS (SELECT 1 FROM statuses WHERE project_id = target AND category IN ('backlog','unstarted','started') AND archived_at IS NULL AND deleted_at IS NULL)
  THEN RAISE EXCEPTION 'A project needs one default, a completed and a non-terminal live status' USING ERRCODE = '23514', CONSTRAINT = 'statuses_live_set_check'; END IF;
  RETURN NULL;
END;
$$;
