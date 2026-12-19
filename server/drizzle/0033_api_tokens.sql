CREATE TABLE "api_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"env" text NOT NULL,
	"selector" text NOT NULL,
	"secret_digest" text NOT NULL,
	"pepper_version" integer NOT NULL,
	"scopes" text[] NOT NULL,
	"project_access" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"rotated_from_id" uuid,
	CONSTRAINT "api_tokens_kind_check" CHECK ("api_tokens"."kind" IN ('personal', 'agent')),
	CONSTRAINT "api_tokens_env_check" CHECK ("api_tokens"."env" IN ('live', 'test', 'self')),
	CONSTRAINT "api_tokens_selector_check" CHECK ("api_tokens"."selector" ~ '^[0-9a-f]{24}$'),
	CONSTRAINT "api_tokens_digest_check" CHECK ("api_tokens"."secret_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "api_tokens_pepper_version_check" CHECK ("api_tokens"."pepper_version" > 0),
	CONSTRAINT "api_tokens_scopes_check" CHECK (cardinality("api_tokens"."scopes") > 0),
	CONSTRAINT "api_tokens_name_check" CHECK (length("api_tokens"."name") BETWEEN 1 AND 120),
	CONSTRAINT "api_tokens_lifetime_check" CHECK ("api_tokens"."expires_at" > "api_tokens"."created_at")
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_rotated_from_fk" FOREIGN KEY ("rotated_from_id") REFERENCES "public"."api_tokens"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_selector_uidx" ON "api_tokens" USING btree ("selector");--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_rotated_from_uidx" ON "api_tokens" USING btree ("rotated_from_id");--> statement-breakpoint
CREATE INDEX "api_tokens_tenant_user_idx" ON "api_tokens" USING btree ("tenant_id","user_id","created_at");