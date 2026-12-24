CREATE TABLE IF NOT EXISTS "saved_view_people" (
	"view_id" uuid NOT NULL,
	"workspace_user_id" uuid NOT NULL,
	CONSTRAINT "saved_view_people_view_id_workspace_user_id_pk" PRIMARY KEY("view_id","workspace_user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "saved_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"workspace_user_id" uuid,
	"page" varchar(16) NOT NULL,
	"name" varchar(60) NOT NULL,
	"query" text NOT NULL,
	"audience" varchar(8) DEFAULT 'me' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_views_user_page_name_uniq" UNIQUE("workspace_user_id","page","name")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "saved_view_people" ADD CONSTRAINT "saved_view_people_view_id_saved_views_id_fk" FOREIGN KEY ("view_id") REFERENCES "public"."saved_views"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "saved_view_people" ADD CONSTRAINT "saved_view_people_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "saved_views_workspace_page_idx" ON "saved_views" USING btree ("workspace_id","page");
--> statement-breakpoint
INSERT INTO "saved_views" ("workspace_id", "workspace_user_id", "page", "name", "query", "audience", "created_at", "updated_at")
SELECT u."workspace_id", v."workspace_user_id", 'inbox', left(v."name", 60), v."query", 'me', v."created_at", v."created_at"
FROM "inbox_views" v JOIN "workspace_users" u ON u."id" = v."workspace_user_id"
ON CONFLICT DO NOTHING;
