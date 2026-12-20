CREATE TABLE IF NOT EXISTS "phi_spot_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"started_by_id" uuid,
	"item_ids" uuid[] NOT NULL,
	"marks" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "phi_spot_checks" ADD CONSTRAINT "phi_spot_checks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "phi_spot_checks" ADD CONSTRAINT "phi_spot_checks_started_by_id_workspace_users_id_fk" FOREIGN KEY ("started_by_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "phi_spot_checks_ws_idx" ON "phi_spot_checks" USING btree ("workspace_id","created_at");