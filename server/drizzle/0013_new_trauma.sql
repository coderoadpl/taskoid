CREATE UNIQUE INDEX "projects_tenant_id_uidx" ON "projects" USING btree ("tenant_id","id");
--> statement-breakpoint
CREATE TABLE "sections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rank" text COLLATE "C" NOT NULL,
	"archived_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "sections_rank_check" CHECK ("sections"."rank" ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
	CONSTRAINT "sections_name_check" CHECK (length("sections"."name") BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE TABLE "statuses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rank" text COLLATE "C" NOT NULL,
	"category" text NOT NULL,
	"color" text DEFAULT 'gray' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "statuses_rank_check" CHECK ("statuses"."rank" ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
	CONSTRAINT "statuses_name_check" CHECK (length("statuses"."name") BETWEEN 1 AND 40),
	CONSTRAINT "statuses_category_check" CHECK ("statuses"."category" IN ('backlog','unstarted','started','completed','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "catalog_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sections" ADD CONSTRAINT "sections_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statuses" ADD CONSTRAINT "statuses_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sections_project_rank_uidx" ON "sections" USING btree ("project_id","rank") WHERE "sections"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "statuses_project_rank_uidx" ON "statuses" USING btree ("project_id","rank") WHERE "statuses"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE projects ADD CONSTRAINT projects_parent_workspace_fk FOREIGN KEY (tenant_id, parent_id) REFERENCES projects(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
INSERT INTO statuses (id, tenant_id, project_id, name, category, rank, is_default)
SELECT taskoid_uuid_v7(), p.tenant_id, p.id, d.name, d.category, d.rank, d.is_default
FROM projects p CROSS JOIN (VALUES
 ('Backlog','backlog','V',false), ('Todo','unstarted','k',true), ('In progress','started','s',false),
 ('Review','started','w',false), ('Done','completed','y',false), ('Cancelled','cancelled','z',false)
) AS d(name,category,rank,is_default);
--> statement-breakpoint
CREATE FUNCTION taskoid_check_status_set() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
  IF TG_TABLE_NAME = 'projects' THEN target := COALESCE(NEW.id, OLD.id);
  ELSE target := COALESCE(NEW.project_id, OLD.project_id); END IF;
  PERFORM id FROM projects WHERE id = target AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM statuses WHERE project_id = target AND is_default AND archived_at IS NULL AND deleted_at IS NULL) <> 1
     OR NOT EXISTS (SELECT 1 FROM statuses WHERE project_id = target AND category = 'completed' AND archived_at IS NULL AND deleted_at IS NULL)
     OR NOT EXISTS (SELECT 1 FROM statuses WHERE project_id = target AND category IN ('backlog','unstarted','started') AND archived_at IS NULL AND deleted_at IS NULL)
  THEN RAISE EXCEPTION 'A project needs one default, a completed and a non-terminal live status' USING ERRCODE = '23514', CONSTRAINT = 'statuses_live_set_check'; END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER statuses_live_set_check AFTER INSERT OR UPDATE OR DELETE ON statuses DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taskoid_check_status_set();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER projects_status_set_check AFTER INSERT OR UPDATE ON projects DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION taskoid_check_status_set();
