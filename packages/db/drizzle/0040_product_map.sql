CREATE TABLE IF NOT EXISTS "product_areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" varchar(80) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"source" varchar(8) DEFAULT 'manual' NOT NULL,
	"evidence" text[],
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "product_area_id" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "product_area_source" varchar(8);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "product_areas" ADD CONSTRAINT "product_areas_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "product_areas" ADD CONSTRAINT "product_areas_parent_id_product_areas_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."product_areas"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_areas_workspace_idx" ON "product_areas" USING btree ("workspace_id","parent_id");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "items" ADD CONSTRAINT "items_product_area_id_product_areas_id_fk" FOREIGN KEY ("product_area_id") REFERENCES "public"."product_areas"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_product_area_idx" ON "items" USING btree ("product_area_id");