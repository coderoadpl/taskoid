CREATE INDEX IF NOT EXISTS "audit_events_tenant_at_id_idx" ON "audit_events" USING btree ("tenant_id","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_logs_tenant_last_activity_id_idx" ON "work_logs" USING btree ("tenant_id","last_activity_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
DROP INDEX IF EXISTS "work_logs_tenant_last_activity_at_idx";--> statement-breakpoint
ALTER TABLE "work_logs" ADD COLUMN IF NOT EXISTS "sensitive_tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "work_logs" l SET "sensitive_tainted" = true
WHERE EXISTS (SELECT 1 FROM "projects" p WHERE p.tenant_id = l.tenant_id AND p.id = l.project_id AND p.sensitivity = 'sensitive')
  OR EXISTS (
    SELECT 1 FROM "worklog_tasks" lt
      JOIN "tasks" t ON t.tenant_id = lt.tenant_id AND t.id = lt.task_id
      JOIN "projects" p ON p.tenant_id = t.tenant_id AND p.id = t.project_id
    WHERE lt.tenant_id = l.tenant_id AND lt.work_log_id = l.id AND p.sensitivity = 'sensitive'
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
