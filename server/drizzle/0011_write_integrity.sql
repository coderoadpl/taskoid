CREATE FUNCTION taskoid_assert_write_count(actual bigint, planned bigint) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  IF actual <> planned THEN
    RAISE EXCEPTION 'write_mismatch: expected %, wrote %', planned, actual USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN true;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION guard_audit_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
FOR EACH STATEMENT EXECUTE FUNCTION guard_audit_truncate();
