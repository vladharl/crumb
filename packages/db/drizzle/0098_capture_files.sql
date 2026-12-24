ALTER TABLE "attachments" ADD COLUMN "capture_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "attachments" ADD CONSTRAINT "attachments_capture_id_inbound_captures_id_fk" FOREIGN KEY ("capture_id") REFERENCES "public"."inbound_captures"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attachments_capture_idx" ON "attachments" USING btree ("capture_id");