ALTER TABLE "product_areas" ADD COLUMN "owner_workspace_user_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "product_areas" ADD CONSTRAINT "product_areas_owner_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("owner_workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
