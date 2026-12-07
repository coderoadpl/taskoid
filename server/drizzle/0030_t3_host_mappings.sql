CREATE TABLE IF NOT EXISTS "t3_host_mappings" (
	"tenant_id" text NOT NULL,
	"host" text NOT NULL,
	"environment_id" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "t3_host_mappings_pkey" PRIMARY KEY("tenant_id","host"),
	CONSTRAINT "t3_host_mappings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "t3_host_mappings_host_check" CHECK (length("t3_host_mappings"."host") BETWEEN 1 AND 512 AND "t3_host_mappings"."host" !~ '[[:cntrl:][:space:]]' AND left("t3_host_mappings"."host", 1) <> '-'),
	CONSTRAINT "t3_host_mappings_environment_check" CHECK (length("t3_host_mappings"."environment_id") BETWEEN 1 AND 512 AND "t3_host_mappings"."environment_id" !~ '[[:cntrl:][:space:]/]' AND "t3_host_mappings"."environment_id" NOT IN ('.', '..')),
	CONSTRAINT "t3_host_mappings_version_check" CHECK ("t3_host_mappings"."version" >= 1)
);
