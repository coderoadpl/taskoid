CREATE TABLE "actors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"kind" text NOT NULL,
	"display_name" text NOT NULL,
	"user_id" text,
	"agent_kind" text,
	"host_label" text,
	"color" text DEFAULT 'gray' NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "actors_kind_check" CHECK (("actors"."kind" = 'human' AND "actors"."user_id" IS NOT NULL AND "actors"."agent_kind" IS NULL AND "actors"."host_label" IS NULL) OR ("actors"."kind" = 'agent' AND "actors"."user_id" IS NULL AND "actors"."agent_kind" IN ('claude-code','t3-code','codex','other') AND "actors"."agent_kind" IS NOT NULL AND "actors"."host_label" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"parent_id" uuid,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"color" text DEFAULT 'gray' NOT NULL,
	"icon" text,
	"sensitivity" text DEFAULT 'normal' NOT NULL,
	"is_inbox" boolean DEFAULT false NOT NULL,
	"estimate_scheme" text DEFAULT 'count' NOT NULL,
	"next_ref_number" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "projects_key_check" CHECK ("projects"."key" ~ '^[A-Z]{2,6}$'),
	CONSTRAINT "projects_inbox_check" CHECK (NOT "projects"."is_inbox" OR ("projects"."key" = 'INB' AND "projects"."parent_id" IS NULL AND "projects"."archived_at" IS NULL AND "projects"."deleted_at" IS NULL)),
	CONSTRAINT "projects_sensitivity_check" CHECK ("projects"."sensitivity" IN ('normal','sensitive')),
	CONSTRAINT "projects_estimate_check" CHECK ("projects"."estimate_scheme" IN ('count','points','minutes')),
	CONSTRAINT "projects_bounds_check" CHECK (length("projects"."name") BETWEEN 1 AND 120 AND octet_length("projects"."description") <= 32768 AND "projects"."next_ref_number" > 0 AND "projects"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "public_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_admins" ADD COLUMN "automatic_personal_owner" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "personal_user_id" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "timezone" text DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "week_start" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "locale" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "actors" ADD CONSTRAINT "actors_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "actors_human_uidx" ON "actors" USING btree ("tenant_id","user_id") WHERE "actors"."kind" = 'human';--> statement-breakpoint
CREATE UNIQUE INDEX "projects_tenant_key_uidx" ON "projects" USING btree ("tenant_id","key") WHERE "projects"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "projects_live_inbox_uidx" ON "projects" USING btree ("tenant_id") WHERE "projects"."is_inbox" AND "projects"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "projects_tenant_idx" ON "projects" USING btree ("tenant_id");--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_public_id_unique" UNIQUE("public_id");--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_personal_user_id_unique" UNIQUE("personal_user_id");--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_week_start_check" CHECK ("tenants"."week_start" BETWEEN 1 AND 7);--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_locale_check" CHECK ("tenants"."locale" IN ('pl','en'));--> statement-breakpoint
CREATE FUNCTION taskoid_uuid_v7() RETURNS uuid LANGUAGE sql VOLATILE AS $$
  SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0')
    || '7' || substring(replace(gen_random_uuid()::text, '-', '') FROM 14 FOR 3)
    || '8' || substring(replace(gen_random_uuid()::text, '-', '') FROM 18 FOR 15))::uuid
$$;
--> statement-breakpoint
ALTER TABLE tenants ALTER COLUMN public_id SET DEFAULT taskoid_uuid_v7();
--> statement-breakpoint
CREATE FUNCTION taskoid_immutable_workspace_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.public_id IS DISTINCT FROM OLD.public_id OR NEW.personal_user_id IS DISTINCT FROM OLD.personal_user_id THEN
    RAISE EXCEPTION 'Workspace identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tenants_immutable_public_id BEFORE UPDATE ON tenants
FOR EACH ROW EXECUTE FUNCTION taskoid_immutable_workspace_id();
--> statement-breakpoint
INSERT INTO projects (id, tenant_id, key, name, is_inbox)
SELECT taskoid_uuid_v7(), id, 'INB', 'Inbox', true FROM tenants
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO actors (id, tenant_id, kind, display_name, user_id)
SELECT taskoid_uuid_v7(), a.tenant_id, 'human', left(coalesce(nullif(u.name, ''), a.user_id), 120), a.user_id
FROM tenant_admins a LEFT JOIN "user" u ON u.id = a.user_id
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO actors (id, tenant_id, kind, display_name, user_id)
SELECT taskoid_uuid_v7(), m.tenant_id, 'human', left(coalesce(nullif(u.name, ''), nullif(m.display_name, ''), m.user_id), 120), m.user_id
FROM members m LEFT JOIN "user" u ON u.id = m.user_id WHERE m.user_id IS NOT NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE FUNCTION taskoid_protect_inbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.is_inbox AND EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
    IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Inbox cannot be deleted'; END IF;
    IF NOT NEW.is_inbox OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION 'Inbox cannot be reassigned';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER projects_protect_inbox BEFORE UPDATE OR DELETE ON projects
FOR EACH ROW EXECUTE FUNCTION taskoid_protect_inbox();

--> statement-breakpoint
CREATE FUNCTION taskoid_ensure_inbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO projects (id, tenant_id, key, name, is_inbox)
  SELECT taskoid_uuid_v7(), NEW.id, 'INB', 'Inbox', true
  WHERE EXISTS (SELECT 1 FROM tenants WHERE id = NEW.id)
    AND NOT EXISTS (SELECT 1 FROM projects WHERE tenant_id = NEW.id AND is_inbox)
  ON CONFLICT DO NOTHING;
  IF EXISTS (SELECT 1 FROM tenants WHERE id = NEW.id)
    AND NOT EXISTS (SELECT 1 FROM projects WHERE tenant_id = NEW.id AND is_inbox AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Workspace must contain an Inbox';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER tenants_ensure_inbox AFTER INSERT ON tenants
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taskoid_ensure_inbox();
