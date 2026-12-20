CREATE TABLE IF NOT EXISTS "portal_votes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"account_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_votes_item_id_account_user_id_unique" UNIQUE("item_id","account_user_id")
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "portal_state" varchar(12);--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "portal_locked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "portal_flags" jsonb;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "portal" jsonb;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "portal_votes" ADD CONSTRAINT "portal_votes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "portal_votes" ADD CONSTRAINT "portal_votes_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "portal_votes" ADD CONSTRAINT "portal_votes_account_user_id_account_users_id_fk" FOREIGN KEY ("account_user_id") REFERENCES "public"."account_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "portal_votes_item_idx" ON "portal_votes" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_portal_idx" ON "items" USING btree ("workspace_id","portal_state");