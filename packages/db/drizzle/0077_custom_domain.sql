ALTER TABLE "workspaces" ADD COLUMN "custom_domain" varchar(253);--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "custom_domain_status" varchar(16);--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "custom_domain_token" varchar(64);--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "custom_domain_cf_id" varchar(64);--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "custom_domain_error" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "custom_domain_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_custom_domain_unique" UNIQUE("custom_domain");