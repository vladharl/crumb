CREATE TABLE IF NOT EXISTS "roadmap_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token" varchar(64) NOT NULL,
	"account_id" uuid,
	"include_unpublished" boolean DEFAULT false NOT NULL,
	"created_by_workspace_user_id" uuid,
	"last_viewed_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roadmap_views_token_unique" UNIQUE("token")
);
--> statement-breakpoint
ALTER TABLE "initiatives" ADD COLUMN "target_quarter" varchar(7);--> statement-breakpoint
ALTER TABLE "initiatives" ADD COLUMN "confidence" varchar(8);--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "portal_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "roadmap_views" ADD CONSTRAINT "roadmap_views_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "roadmap_views" ADD CONSTRAINT "roadmap_views_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "roadmap_views" ADD CONSTRAINT "roadmap_views_created_by_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("created_by_workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "roadmap_views_workspace_idx" ON "roadmap_views" USING btree ("workspace_id");