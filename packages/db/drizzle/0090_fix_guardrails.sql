CREATE TABLE IF NOT EXISTS "fix_passes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"repo" text NOT NULL,
	"hash" varchar(64) NOT NULL,
	"created_by_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"item_id" uuid,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fix_passes_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
DROP INDEX IF EXISTS "fix_runs_active_uniq";--> statement-breakpoint
ALTER TABLE "fix_runs" ADD COLUMN "test_diff" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fix_passes" ADD CONSTRAINT "fix_passes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fix_passes" ADD CONSTRAINT "fix_passes_created_by_id_workspace_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."workspace_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fix_passes" ADD CONSTRAINT "fix_passes_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fix_passes_item_idx" ON "fix_passes" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "fix_runs_active_uniq" ON "fix_runs" USING btree ("item_id") WHERE status in ('writing', 'held', 'testing', 'shipping');