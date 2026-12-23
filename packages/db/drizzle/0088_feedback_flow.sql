CREATE TABLE IF NOT EXISTS "flow_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"rule_id" uuid,
	"rule_name" varchar(80),
	"type" varchar(16) NOT NULL,
	"wanted" varchar(8) NOT NULL,
	"lane" varchar(8) NOT NULL,
	"stopped" varchar(12),
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"corrected_lane" varchar(8),
	"corrected_by_id" uuid,
	"corrected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flow_decisions_item_id_unique" UNIQUE("item_id")
);
--> statement-breakpoint
ALTER TABLE "fix_runs" ADD COLUMN "verdict" varchar(8);--> statement-breakpoint
ALTER TABLE "fix_runs" ADD COLUMN "decided_by" text;--> statement-breakpoint
ALTER TABLE "fix_runs" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "lane" varchar(8);--> statement-breakpoint
ALTER TABLE "routing_rules" ADD COLUMN "outcome" varchar(8);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "flow_decisions" ADD CONSTRAINT "flow_decisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "flow_decisions" ADD CONSTRAINT "flow_decisions_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "flow_decisions" ADD CONSTRAINT "flow_decisions_rule_id_routing_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."routing_rules"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "flow_decisions" ADD CONSTRAINT "flow_decisions_corrected_by_id_workspace_users_id_fk" FOREIGN KEY ("corrected_by_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "flow_decisions_ws_idx" ON "flow_decisions" USING btree ("workspace_id","created_at");