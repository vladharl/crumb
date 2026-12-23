ALTER TABLE "initiatives" ADD COLUMN "target_date" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "promise_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "promise_on_ship" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "promise_by_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "items" ADD CONSTRAINT "items_promise_by_id_workspace_users_id_fk" FOREIGN KEY ("promise_by_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
