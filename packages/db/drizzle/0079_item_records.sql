CREATE TABLE IF NOT EXISTS "item_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"provider" varchar(16) NOT NULL,
	"object" varchar(80) NOT NULL,
	"record_id" varchar(32) NOT NULL,
	"label" text,
	"url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_records_uniq" UNIQUE("item_id","provider","record_id")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "item_records" ADD CONSTRAINT "item_records_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "item_records" ADD CONSTRAINT "item_records_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_records_record_idx" ON "item_records" USING btree ("workspace_id","provider","record_id");