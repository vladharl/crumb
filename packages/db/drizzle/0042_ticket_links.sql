CREATE TABLE IF NOT EXISTS "item_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"provider" varchar(16) NOT NULL,
	"ticket_key" text NOT NULL,
	"ticket_uid" text,
	"url" text,
	"status" text,
	"status_category" varchar(8),
	"project" text,
	"release" text,
	"released_at" timestamp with time zone,
	"evidence_comment_id" text,
	"evidence_hash" varchar(64),
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_tickets_item_ticket_uniq" UNIQUE("item_id","provider","ticket_key")
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "linear_refresh_token" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "linear_token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "ticket_sync" jsonb;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "item_tickets" ADD CONSTRAINT "item_tickets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "item_tickets" ADD CONSTRAINT "item_tickets_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_tickets_item_idx" ON "item_tickets" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_tickets_uid_idx" ON "item_tickets" USING btree ("workspace_id","provider","ticket_uid");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_tickets_key_idx" ON "item_tickets" USING btree ("workspace_id","provider","ticket_key");--> statement-breakpoint
-- Backfill: every item's single legacy link becomes its first item_tickets row.
INSERT INTO "item_tickets" ("workspace_id", "item_id", "provider", "ticket_key", "ticket_uid", "url", "status", "synced_at")
SELECT "workspace_id", "id", "external_provider", "external_ticket_id", "external_ticket_uid", "external_ticket_url", "external_status", "external_synced_at"
FROM "items"
WHERE "external_provider" IS NOT NULL AND "external_ticket_id" IS NOT NULL
ON CONFLICT DO NOTHING;
