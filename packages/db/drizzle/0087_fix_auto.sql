DROP INDEX IF EXISTS "fix_runs_active_uniq";--> statement-breakpoint
ALTER TABLE "fix_runs" ADD COLUMN "auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fix_runs" ADD COLUMN "ship" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "fix" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "fix_runs_active_uniq" ON "fix_runs" USING btree ("item_id") WHERE status in ('writing', 'testing', 'shipping');