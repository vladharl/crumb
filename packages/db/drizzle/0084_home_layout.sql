ALTER TABLE "workspace_users" ADD COLUMN "home_wide" text[];--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "home_wide" text[];--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "setup_skipped_at" timestamp with time zone;