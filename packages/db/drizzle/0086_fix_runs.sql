CREATE TABLE IF NOT EXISTS "fix_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"repo" text NOT NULL,
	"status" varchar(10) DEFAULT 'writing' NOT NULL,
	"why" varchar(12),
	"detail" text,
	"summary" text,
	"diff" text,
	"changed_lines" integer,
	"issue_key" text,
	"issue_url" text,
	"pr_url" text,
	"model" varchar(64),
	"requested_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fix_runs" ADD CONSTRAINT "fix_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fix_runs" ADD CONSTRAINT "fix_runs_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fix_runs" ADD CONSTRAINT "fix_runs_requested_by_id_workspace_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fix_runs_item_idx" ON "fix_runs" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fix_runs_ws_status_idx" ON "fix_runs" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "fix_runs_active_uniq" ON "fix_runs" USING btree ("item_id") WHERE status in ('writing', 'testing');