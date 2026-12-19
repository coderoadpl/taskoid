CREATE TABLE "oauth_access_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"selector" text NOT NULL,
	"secret_digest" text NOT NULL,
	"pepper_version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"scopes" text[] NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "oauth_access_tokens_selector_check" CHECK ("oauth_access_tokens"."selector" ~ '^[0-9a-f]{24}$'),
	CONSTRAINT "oauth_access_tokens_digest_check" CHECK ("oauth_access_tokens"."secret_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_access_tokens_pepper_version_check" CHECK ("oauth_access_tokens"."pepper_version" > 0),
	CONSTRAINT "oauth_access_tokens_scopes_check" CHECK (cardinality("oauth_access_tokens"."scopes") > 0),
	CONSTRAINT "oauth_access_tokens_lifetime_check" CHECK ("oauth_access_tokens"."expires_at" > "oauth_access_tokens"."created_at")
);
--> statement-breakpoint
CREATE TABLE "oauth_authorization_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"selector" text NOT NULL,
	"secret_digest" text NOT NULL,
	"pepper_version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "oauth_authorization_codes_selector_check" CHECK ("oauth_authorization_codes"."selector" ~ '^[0-9a-f]{24}$'),
	CONSTRAINT "oauth_authorization_codes_digest_check" CHECK ("oauth_authorization_codes"."secret_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_authorization_codes_pepper_version_check" CHECK ("oauth_authorization_codes"."pepper_version" > 0),
	CONSTRAINT "oauth_authorization_codes_challenge_check" CHECK ("oauth_authorization_codes"."code_challenge" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "oauth_authorization_codes_lifetime_check" CHECK ("oauth_authorization_codes"."expires_at" > "oauth_authorization_codes"."created_at")
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"id" uuid PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"scopes" text[] NOT NULL,
	"resources" text[] NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"disabled_at" timestamp with time zone,
	CONSTRAINT "oauth_clients_client_id_check" CHECK ("oauth_clients"."client_id" ~ '^[a-z0-9][a-z0-9._-]{2,63}$'),
	CONSTRAINT "oauth_clients_name_check" CHECK (length("oauth_clients"."name") BETWEEN 1 AND 120),
	CONSTRAINT "oauth_clients_redirect_uris_check" CHECK (cardinality("oauth_clients"."redirect_uris") > 0),
	CONSTRAINT "oauth_clients_scopes_check" CHECK (cardinality("oauth_clients"."scopes") > 0),
	CONSTRAINT "oauth_clients_resources_check" CHECK (cardinality("oauth_clients"."resources") > 0 AND "oauth_clients"."resources" <@ ARRAY['api', 'mcp']::text[])
);
--> statement-breakpoint
CREATE TABLE "oauth_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"client_id" uuid NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"scopes" text[] NOT NULL,
	"resource" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "oauth_grants_scopes_check" CHECK (cardinality("oauth_grants"."scopes") > 0),
	CONSTRAINT "oauth_grants_resource_check" CHECK ("oauth_grants"."resource" IN ('api', 'mcp'))
);
--> statement-breakpoint
CREATE TABLE "oauth_refresh_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"selector" text NOT NULL,
	"secret_digest" text NOT NULL,
	"pepper_version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"scopes" text[] NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "oauth_refresh_tokens_selector_check" CHECK ("oauth_refresh_tokens"."selector" ~ '^[0-9a-f]{24}$'),
	CONSTRAINT "oauth_refresh_tokens_digest_check" CHECK ("oauth_refresh_tokens"."secret_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_refresh_tokens_pepper_version_check" CHECK ("oauth_refresh_tokens"."pepper_version" > 0),
	CONSTRAINT "oauth_refresh_tokens_scopes_check" CHECK (cardinality("oauth_refresh_tokens"."scopes") > 0),
	CONSTRAINT "oauth_refresh_tokens_lifetime_check" CHECK ("oauth_refresh_tokens"."expires_at" > "oauth_refresh_tokens"."created_at")
);
--> statement-breakpoint
ALTER TABLE "oauth_access_tokens" ADD CONSTRAINT "oauth_access_tokens_grant_id_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_codes" ADD CONSTRAINT "oauth_authorization_codes_grant_id_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_tokens" ADD CONSTRAINT "oauth_refresh_tokens_grant_id_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_access_tokens_selector_uidx" ON "oauth_access_tokens" USING btree ("selector");--> statement-breakpoint
CREATE INDEX "oauth_access_tokens_grant_idx" ON "oauth_access_tokens" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_authorization_codes_selector_uidx" ON "oauth_authorization_codes" USING btree ("selector");--> statement-breakpoint
CREATE INDEX "oauth_authorization_codes_grant_idx" ON "oauth_authorization_codes" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_clients_client_id_uidx" ON "oauth_clients" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_grants_tenant_user_idx" ON "oauth_grants" USING btree ("tenant_id","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_refresh_tokens_selector_uidx" ON "oauth_refresh_tokens" USING btree ("selector");--> statement-breakpoint
CREATE INDEX "oauth_refresh_tokens_grant_idx" ON "oauth_refresh_tokens" USING btree ("grant_id");--> statement-breakpoint
INSERT INTO "oauth_clients" ("id", "client_id", "name", "redirect_uris", "scopes", "resources", "created_at") VALUES
  ('b7a1c0de-0000-4000-8000-000000000001', 'taskoid-cli', 'Taskoid CLI', ARRAY['http://127.0.0.1/callback', 'http://[::1]/callback']::text[], ARRAY['profile:read', 'workspace:read', 'projects:read', 'projects:create', 'projects:update', 'projects:archive', 'tasks:read', 'tasks:create', 'tasks:update', 'tasks:complete', 'tasks:delete', 'comments:read', 'comments:create', 'comments:update', 'comments:delete', 'attachments:read', 'attachments:write', 'attachments:delete', 'labels:read', 'labels:write', 'fields:read', 'fields:write', 'views:read', 'views:write', 'sprints:read', 'sprints:write', 'epics:read', 'epics:write', 'templates:read', 'templates:write', 'worklogs:read', 'worklogs:write', 'proposals:read', 'proposals:create', 'audit:read', 'changes:read', 'import:run', 'export:run', 'sensitive:read']::text[], ARRAY['api', 'mcp']::text[], now()),
  ('b7a1c0de-0000-4000-8000-000000000002', 'taskoid-apple', 'Taskoid for Apple platforms', ARRAY['taskoid://oauth/callback']::text[], ARRAY['profile:read', 'workspace:read', 'projects:read', 'projects:create', 'projects:update', 'projects:archive', 'tasks:read', 'tasks:create', 'tasks:update', 'tasks:complete', 'tasks:delete', 'comments:read', 'comments:create', 'comments:update', 'comments:delete', 'attachments:read', 'attachments:write', 'attachments:delete', 'labels:read', 'labels:write', 'fields:read', 'fields:write', 'views:read', 'views:write', 'sprints:read', 'sprints:write', 'epics:read', 'epics:write', 'templates:read', 'templates:write', 'worklogs:read', 'worklogs:write', 'proposals:read', 'proposals:create', 'audit:read', 'changes:read', 'import:run', 'export:run', 'sensitive:read']::text[], ARRAY['api', 'mcp']::text[], now())
ON CONFLICT ("client_id") DO NOTHING;