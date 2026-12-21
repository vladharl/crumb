CREATE TABLE IF NOT EXISTS "signal_alert_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"config" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"by_workspace_user_id" uuid,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signal_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"rule_id" uuid,
	"rule_name" varchar(80) NOT NULL,
	"topic_id" uuid,
	"topic_name" varchar(80),
	"metric" varchar(10) NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"observed" integer NOT NULL,
	"expected" double precision NOT NULL,
	"p" double precision NOT NULL,
	"sample_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"delivered" jsonb DEFAULT '{"emails":0,"slack":false,"webhook":false}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_alert_rules" ADD CONSTRAINT "signal_alert_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_alert_rules" ADD CONSTRAINT "signal_alert_rules_by_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("by_workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_alerts" ADD CONSTRAINT "signal_alerts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_alerts" ADD CONSTRAINT "signal_alerts_rule_id_signal_alert_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."signal_alert_rules"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_alerts" ADD CONSTRAINT "signal_alerts_topic_id_signal_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."signal_topics"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signal_alert_rules_ws_idx" ON "signal_alert_rules" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signal_alerts_ws_time_idx" ON "signal_alerts" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signal_alerts_rule_topic_idx" ON "signal_alerts" USING btree ("rule_id","topic_id","created_at");