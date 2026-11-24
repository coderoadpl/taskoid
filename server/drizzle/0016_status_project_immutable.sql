CREATE FUNCTION taskoid_keep_status_project() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'An existing status cannot move to another project' USING ERRCODE = '23514', CONSTRAINT = 'statuses_project_immutable';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER statuses_project_immutable BEFORE UPDATE OF project_id ON statuses FOR EACH ROW EXECUTE FUNCTION taskoid_keep_status_project();
