ALTER TABLE "public_follows" ADD COLUMN "locale" varchar(16);--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "locale" varchar(16) DEFAULT 'en' NOT NULL;