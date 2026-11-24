ALTER TABLE tasks ADD COLUMN parent_id uuid;
--> statement-breakpoint
ALTER TABLE tasks ADD CONSTRAINT tasks_parent_fk FOREIGN KEY(parent_id) REFERENCES tasks(id) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE INDEX tasks_parent_idx ON tasks(parent_id);
--> statement-breakpoint
CREATE FUNCTION taskoid_validate_task_tree() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE invalid boolean;
BEGIN
  IF TG_OP='UPDATE' AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id
    AND NEW.project_id=OLD.project_id AND NEW.tenant_id=OLD.tenant_id
    AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN RETURN NULL; END IF;
  WITH RECURSIVE subtree AS (
    SELECT id, parent_id, project_id, tenant_id, deleted_at, ARRAY[id] AS visited, 0 AS depth FROM tasks WHERE id=NEW.id
    UNION ALL
    SELECT t.id, t.parent_id, t.project_id, t.tenant_id, t.deleted_at, s.visited || t.id, s.depth+1
    FROM subtree s JOIN tasks t ON t.parent_id=s.id AND t.deleted_at IS NULL
    WHERE NOT t.id=ANY(s.visited) AND s.depth<=4
  ), ancestry AS (
    SELECT id, parent_id, project_id, tenant_id, ARRAY[id] AS visited, 0 AS depth, false AS invalid
    FROM subtree WHERE deleted_at IS NULL
    UNION ALL
    SELECT a.id, p.parent_id, a.project_id, a.tenant_id, a.visited || p.id, a.depth+1,
      p.id=ANY(a.visited) OR p.project_id<>a.project_id OR p.tenant_id<>a.tenant_id OR p.deleted_at IS NOT NULL
    FROM ancestry a JOIN tasks p ON p.id=a.parent_id
    WHERE NOT a.invalid AND a.depth<=4
  ) SELECT EXISTS(SELECT 1 FROM ancestry a WHERE a.invalid OR a.depth>4) INTO invalid;
  IF invalid THEN RAISE EXCEPTION 'Invalid task tree' USING ERRCODE='23514', CONSTRAINT='tasks_tree_check'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER tasks_tree_check AFTER INSERT OR UPDATE ON tasks DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taskoid_validate_task_tree();
