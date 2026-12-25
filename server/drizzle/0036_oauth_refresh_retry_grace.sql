ALTER TABLE "oauth_access_tokens" ADD COLUMN "first_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "oauth_access_tokens" ADD COLUMN "rotated_from_id" uuid;--> statement-breakpoint
ALTER TABLE "oauth_refresh_tokens" ADD COLUMN "rotated_from_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_access_tokens_live_successor_uidx" ON "oauth_access_tokens" USING btree ("rotated_from_id") WHERE "oauth_access_tokens"."revoked_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_refresh_tokens_live_successor_uidx" ON "oauth_refresh_tokens" USING btree ("rotated_from_id") WHERE "oauth_refresh_tokens"."used_at" IS NULL;