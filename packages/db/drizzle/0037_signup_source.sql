ALTER TABLE "pending_signups" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "signup_source" text;