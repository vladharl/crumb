CREATE TABLE IF NOT EXISTS "analytics_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" varchar(16) NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret" text NOT NULL,
	"last_synced_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analytics_connections_ws_provider_uniq" UNIQUE("workspace_id","provider")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cohort_members" (
	"cohort_id" uuid NOT NULL,
	"account_user_id" uuid NOT NULL,
	CONSTRAINT "cohort_members_cohort_id_account_user_id_pk" PRIMARY KEY("cohort_id","account_user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cohorts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_id" varchar(64) NOT NULL,
	"name" varchar(200) NOT NULL,
	"size" integer,
	"matched" integer DEFAULT 0 NOT NULL,
	"selected" boolean DEFAULT false NOT NULL,
	"synced_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "cohorts_connection_external_uniq" UNIQUE("connection_id","external_id")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "analytics_connections" ADD CONSTRAINT "analytics_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "cohort_members" ADD CONSTRAINT "cohort_members_cohort_id_cohorts_id_fk" FOREIGN KEY ("cohort_id") REFERENCES "public"."cohorts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "cohort_members" ADD CONSTRAINT "cohort_members_account_user_id_account_users_id_fk" FOREIGN KEY ("account_user_id") REFERENCES "public"."account_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "cohorts" ADD CONSTRAINT "cohorts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "cohorts" ADD CONSTRAINT "cohorts_connection_id_analytics_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."analytics_connections"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cohort_members_user_idx" ON "cohort_members" USING btree ("account_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cohorts_workspace_idx" ON "cohorts" USING btree ("workspace_id");