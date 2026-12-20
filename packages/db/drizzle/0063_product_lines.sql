CREATE TABLE IF NOT EXISTS "product_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" varchar(60) NOT NULL,
	"owner_workspace_user_id" uuid,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_lines_ws_name_uniq" UNIQUE("workspace_id","name")
);
--> statement-breakpoint
ALTER TABLE "product_areas" ADD COLUMN "product_line_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "product_lines" ADD CONSTRAINT "product_lines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "product_lines" ADD CONSTRAINT "product_lines_owner_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("owner_workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "product_areas" ADD CONSTRAINT "product_areas_product_line_id_product_lines_id_fk" FOREIGN KEY ("product_line_id") REFERENCES "public"."product_lines"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_areas_line_idx" ON "product_areas" USING btree ("product_line_id");
--> statement-breakpoint
-- The product line of a product map node: its own, else its parent's (the map
-- is two levels: themes and their areas).
CREATE OR REPLACE FUNCTION crumb_area_line(area uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(a.product_line_id, p.product_line_id)
  FROM product_areas a LEFT JOIN product_areas p ON p.id = a.parent_id
  WHERE a.id = area
$$;
