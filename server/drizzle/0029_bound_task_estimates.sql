UPDATE "tasks" SET "estimate" = NULL WHERE "estimate" IS NOT NULL AND NOT ("estimate" >= 0 AND "estimate" <= 1000000);
--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_estimate_check";
--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_estimate_check" CHECK ("tasks"."estimate" IS NULL OR ("tasks"."estimate" >= 0 AND "tasks"."estimate" <= 1000000));
