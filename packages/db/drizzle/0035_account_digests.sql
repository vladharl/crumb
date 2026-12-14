ALTER TABLE "accounts" ADD COLUMN "digest_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "account_digest" varchar(8);--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "account_digest_quiet_only" boolean DEFAULT true NOT NULL;