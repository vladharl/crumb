ALTER TABLE "changelog_entries" ADD COLUMN "version" varchar(40);--> statement-breakpoint
ALTER TABLE "changelog_entries" ADD COLUMN "links" jsonb DEFAULT '[]'::jsonb NOT NULL;