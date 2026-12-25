ALTER TABLE "workspaces" ADD COLUMN "setup" jsonb;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "email_other_sources" boolean DEFAULT false NOT NULL;