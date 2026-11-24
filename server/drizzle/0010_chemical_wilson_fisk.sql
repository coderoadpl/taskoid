CREATE TABLE "audit_counters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"seq" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"seq" bigint NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"actor_user_id" text NOT NULL,
	"actor_id" uuid,
	"token_id" uuid,
	"session_id" text,
	"host" text,
	"source" text NOT NULL,
	"request_id" text NOT NULL,
	"idempotency_key" text,
	"plan_id" uuid,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" text NOT NULL,
	"changes" jsonb NOT NULL,
	CONSTRAINT "audit_events_source_check" CHECK ("audit_events"."source" IN ('web','macos','ios','cli','mcp','api','hook','import','system'))
);
--> statement-breakpoint
CREATE TABLE "idempotency_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"principal" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"state" text NOT NULL,
	"response_status" text,
	"response_headers" jsonb,
	"response_body" text,
	"resulting_ids" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_records_state_check" CHECK ("idempotency_records"."state" IN ('in_progress','completed'))
);
--> statement-breakpoint
ALTER TABLE "audit_counters" ADD CONSTRAINT "audit_counters_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_counters_tenant_uidx" ON "audit_counters" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_events_tenant_seq_uidx" ON "audit_events" USING btree ("tenant_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_records_scope_uidx" ON "idempotency_records" USING btree ("tenant_id","principal","key");--> statement-breakpoint
CREATE INDEX "idempotency_records_created_idx" ON "idempotency_records" USING btree ("created_at");--> statement-breakpoint
CREATE FUNCTION guard_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_events is append-only' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION guard_audit_append_only();
--> statement-breakpoint
CREATE FUNCTION purge_idempotency_records() RETURNS void LANGUAGE sql AS $$
  DELETE FROM idempotency_records WHERE created_at <= now() - interval '31 days';
  UPDATE idempotency_records SET response_status = NULL, response_headers = NULL, response_body = NULL
  WHERE created_at <= now() - interval '24 hours' AND response_body IS NOT NULL;
$$;
