ALTER TABLE statuses ADD COLUMN wip_limit integer;
--> statement-breakpoint
ALTER TABLE statuses ADD CONSTRAINT statuses_wip_limit_check CHECK (wip_limit IS NULL OR wip_limit BETWEEN 1 AND 999);
