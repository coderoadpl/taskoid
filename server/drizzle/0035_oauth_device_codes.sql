CREATE TABLE "oauth_device_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"client_id" uuid NOT NULL,
	"selector" text NOT NULL,
	"secret_digest" text NOT NULL,
	"pepper_version" integer NOT NULL,
	"user_code_digest" text NOT NULL,
	"scopes" text[] NOT NULL,
	"resource" text NOT NULL,
	"interval_seconds" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_polled_at" timestamp with time zone,
	"grant_id" uuid,
	"denied_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "oauth_device_codes_selector_check" CHECK ("oauth_device_codes"."selector" ~ '^[0-9a-f]{24}$'),
	CONSTRAINT "oauth_device_codes_digest_check" CHECK ("oauth_device_codes"."secret_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_device_codes_user_code_digest_check" CHECK ("oauth_device_codes"."user_code_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_device_codes_pepper_version_check" CHECK ("oauth_device_codes"."pepper_version" > 0),
	CONSTRAINT "oauth_device_codes_scopes_check" CHECK (cardinality("oauth_device_codes"."scopes") > 0),
	CONSTRAINT "oauth_device_codes_resource_check" CHECK ("oauth_device_codes"."resource" IN ('api', 'mcp')),
	CONSTRAINT "oauth_device_codes_interval_check" CHECK ("oauth_device_codes"."interval_seconds" BETWEEN 1 AND 300),
	CONSTRAINT "oauth_device_codes_lifetime_check" CHECK ("oauth_device_codes"."expires_at" > "oauth_device_codes"."created_at"),
	CONSTRAINT "oauth_device_codes_outcome_check" CHECK ("oauth_device_codes"."grant_id" IS NULL OR "oauth_device_codes"."denied_at" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "device_grant" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_device_codes" ADD CONSTRAINT "oauth_device_codes_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_device_codes" ADD CONSTRAINT "oauth_device_codes_grant_id_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_device_codes_selector_uidx" ON "oauth_device_codes" USING btree ("selector");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_device_codes_user_code_uidx" ON "oauth_device_codes" USING btree ("user_code_digest");--> statement-breakpoint
CREATE INDEX "oauth_device_codes_expires_idx" ON "oauth_device_codes" USING btree ("expires_at");--> statement-breakpoint
UPDATE "oauth_clients" SET "device_grant" = true, "scopes" = CASE WHEN 'pat:issue' = ANY("scopes") THEN "scopes" ELSE array_append("scopes", 'pat:issue') END WHERE "client_id" = 'taskoid-cli';
