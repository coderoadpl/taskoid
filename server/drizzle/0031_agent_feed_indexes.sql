CREATE INDEX IF NOT EXISTS "audit_events_tenant_at_id_idx" ON "audit_events" USING btree ("tenant_id","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_logs_tenant_last_activity_id_idx" ON "work_logs" USING btree ("tenant_id","last_activity_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
DROP INDEX IF EXISTS "work_logs_tenant_last_activity_at_idx";--> statement-breakpoint
ALTER TABLE "work_logs" ADD COLUMN IF NOT EXISTS "sensitive_tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION taskoid_public_id_uuid(raw text, prefix text) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE
    WHEN raw ~ ('^' || prefix || '_[0-7][0123456789abcdefghjkmnpqrstvwxyz]{25}$') THEN (
      SELECT (lpad(to_hex(substring(bits FROM 3 FOR 64)::bit(64)::bigint), 16, '0')
        || lpad(to_hex(substring(bits FROM 67 FOR 64)::bit(64)::bigint), 16, '0'))::uuid
      FROM (
        SELECT string_agg(((strpos('0123456789abcdefghjkmnpqrstvwxyz', substr(raw, length(prefix) + 1 + n, 1)) - 1)::bit(5))::text, '' ORDER BY n)::varbit AS bits
        FROM generate_series(1, 26) AS n
      ) AS decoded)
    WHEN raw ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN raw::uuid
  END
$$;
--> statement-breakpoint
WITH sensitive_projects AS (
  SELECT p.tenant_id, p.id FROM projects p WHERE p.sensitivity = 'sensitive'
  UNION
  SELECT a.tenant_id, taskoid_public_id_uuid(a.entity_id, 'prj') FROM audit_events a
    CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(a.changes) WHEN 'array' THEN a.changes ELSE '[]'::jsonb END) AS c(value)
  WHERE a.entity_type = 'project' AND c.value ->> 'field' = 'sensitivity' AND 'sensitive' IN (c.value ->> 'before', c.value ->> 'after')
), proven_projects AS (
  SELECT p.tenant_id, p.id FROM projects p
  UNION
  SELECT a.tenant_id, taskoid_public_id_uuid(a.entity_id, 'prj') FROM audit_events a
    CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(a.changes) WHEN 'array' THEN a.changes ELSE '[]'::jsonb END) AS c(value)
  WHERE a.entity_type = 'project' AND c.value ->> 'field' = 'sensitivity' AND c.value ->> 'after' = 'normal'
), task_moves AS (
  SELECT a.tenant_id, taskoid_public_id_uuid(a.entity_id, 'tsk') AS task_id,
    CASE WHEN side.v IS NULL OR jsonb_typeof(side.v) <> 'string' THEN NULL ELSE taskoid_public_id_uuid(side.v #>> '{}', 'prj') END AS project_id
  FROM audit_events a
    CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(a.changes) WHEN 'array' THEN a.changes ELSE '[]'::jsonb END) AS c(value)
    CROSS JOIN LATERAL (VALUES ('before', c.value -> 'before'), ('after', c.value -> 'after')) AS side(name, v)
  WHERE a.entity_type = 'task' AND c.value ->> 'field' = 'projectId'
    AND NOT (a.action = 'task.create' AND side.name = 'before' AND jsonb_typeof(side.v) = 'null')
), tainting_tasks AS (
  SELECT t.tenant_id, t.id FROM tasks t JOIN sensitive_projects s ON s.tenant_id = t.tenant_id AND s.id = t.project_id
  UNION
  SELECT m.tenant_id, m.task_id FROM task_moves m
  WHERE m.task_id IS NOT NULL AND (m.project_id IS NULL
    OR EXISTS (SELECT 1 FROM sensitive_projects s WHERE s.tenant_id = m.tenant_id AND s.id = m.project_id)
    OR NOT EXISTS (SELECT 1 FROM proven_projects n WHERE n.tenant_id = m.tenant_id AND n.id = m.project_id))
), log_changes AS (
  SELECT a.tenant_id, taskoid_public_id_uuid(a.entity_id, 'wl') AS log_id, c.value ->> 'field' AS field, side.v
  FROM audit_events a
    CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(a.changes) WHEN 'array' THEN a.changes ELSE '[]'::jsonb END) AS c(value)
    CROSS JOIN LATERAL (VALUES (c.value -> 'before'), (c.value -> 'after')) AS side(v)
  WHERE a.entity_type = 'work_log' AND c.value ->> 'field' IN ('projectId', 'tasks') AND side.v IS NOT NULL AND jsonb_typeof(side.v) <> 'null'
), log_tasks AS (
  SELECT r.tenant_id, r.log_id, taskoid_public_id_uuid(link.v ->> 'taskId', 'tsk') AS task_id
  FROM log_changes r
    CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(r.v) WHEN 'array' THEN r.v ELSE jsonb_build_array(r.v) END) AS link(v)
  WHERE r.field = 'tasks'
  UNION
  SELECT lt.tenant_id, lt.work_log_id, lt.task_id FROM worklog_tasks lt
), tainted_logs AS (
  SELECT r.tenant_id, r.log_id FROM log_changes r
  WHERE r.field = 'projectId' AND (taskoid_public_id_uuid(r.v #>> '{}', 'prj') IS NULL
    OR EXISTS (SELECT 1 FROM sensitive_projects s WHERE s.tenant_id = r.tenant_id AND s.id = taskoid_public_id_uuid(r.v #>> '{}', 'prj'))
    OR NOT EXISTS (SELECT 1 FROM proven_projects n WHERE n.tenant_id = r.tenant_id AND n.id = taskoid_public_id_uuid(r.v #>> '{}', 'prj')))
  UNION
  SELECT r.tenant_id, r.log_id FROM log_tasks r
  WHERE r.task_id IS NULL
    OR EXISTS (SELECT 1 FROM tainting_tasks x WHERE x.tenant_id = r.tenant_id AND x.id = r.task_id)
    OR (NOT EXISTS (SELECT 1 FROM tasks t WHERE t.tenant_id = r.tenant_id AND t.id = r.task_id)
      AND NOT EXISTS (SELECT 1 FROM task_moves m WHERE m.tenant_id = r.tenant_id AND m.task_id = r.task_id))
)
UPDATE work_logs l SET sensitive_tainted = true
WHERE NOT l.sensitive_tainted AND (
  EXISTS (SELECT 1 FROM sensitive_projects s WHERE s.tenant_id = l.tenant_id AND s.id = l.project_id)
  OR EXISTS (SELECT 1 FROM tainted_logs t WHERE t.tenant_id = l.tenant_id AND t.log_id = l.id)
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION taskoid_latch_work_log_taint() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.sensitive_tainted THEN
    NEW.sensitive_tainted := true;
  END IF;
  IF NEW.project_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM projects p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.project_id AND p.sensitivity = 'sensitive'
  ) THEN
    NEW.sensitive_tainted := true;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS work_logs_sensitive_taint ON work_logs;--> statement-breakpoint
CREATE TRIGGER work_logs_sensitive_taint BEFORE INSERT OR UPDATE ON work_logs FOR EACH ROW EXECUTE FUNCTION taskoid_latch_work_log_taint();--> statement-breakpoint
CREATE OR REPLACE FUNCTION taskoid_taint_linked_work_log() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE work_logs l SET sensitive_tainted = true
  WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.work_log_id AND NOT l.sensitive_tainted
    AND EXISTS (
      SELECT 1 FROM tasks t JOIN projects p ON p.tenant_id = t.tenant_id AND p.id = t.project_id
      WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.task_id AND p.sensitivity = 'sensitive'
    );
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS worklog_tasks_sensitive_taint ON worklog_tasks;--> statement-breakpoint
CREATE TRIGGER worklog_tasks_sensitive_taint AFTER INSERT OR UPDATE ON worklog_tasks FOR EACH ROW EXECUTE FUNCTION taskoid_taint_linked_work_log();--> statement-breakpoint
CREATE OR REPLACE FUNCTION taskoid_taint_moved_task_work_logs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.project_id IS DISTINCT FROM OLD.project_id AND EXISTS (
    SELECT 1 FROM projects p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.project_id AND p.sensitivity = 'sensitive'
  ) THEN
    UPDATE work_logs l SET sensitive_tainted = true
    FROM worklog_tasks lt
    WHERE lt.tenant_id = NEW.tenant_id AND lt.task_id = NEW.id
      AND l.tenant_id = lt.tenant_id AND l.id = lt.work_log_id AND NOT l.sensitive_tainted;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS tasks_work_log_taint ON tasks;--> statement-breakpoint
CREATE TRIGGER tasks_work_log_taint AFTER UPDATE OF project_id ON tasks FOR EACH ROW EXECUTE FUNCTION taskoid_taint_moved_task_work_logs();--> statement-breakpoint
CREATE OR REPLACE FUNCTION taskoid_taint_sensitive_project_work_logs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.sensitivity = 'sensitive' AND OLD.sensitivity IS DISTINCT FROM 'sensitive' THEN
    UPDATE work_logs l SET sensitive_tainted = true
    WHERE l.tenant_id = NEW.tenant_id AND NOT l.sensitive_tainted
      AND (l.project_id = NEW.id OR EXISTS (
        SELECT 1 FROM worklog_tasks lt JOIN tasks t ON t.tenant_id = lt.tenant_id AND t.id = lt.task_id
        WHERE lt.tenant_id = l.tenant_id AND lt.work_log_id = l.id AND t.project_id = NEW.id
      ));
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS projects_work_log_taint ON projects;--> statement-breakpoint
CREATE TRIGGER projects_work_log_taint AFTER UPDATE OF sensitivity ON projects FOR EACH ROW EXECUTE FUNCTION taskoid_taint_sensitive_project_work_logs();
