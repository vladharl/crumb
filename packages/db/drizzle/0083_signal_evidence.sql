ALTER TABLE "signals" ADD COLUMN "evidence_item_id" uuid;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "sorted_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signals" ADD CONSTRAINT "signals_evidence_item_id_items_id_fk" FOREIGN KEY ("evidence_item_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_evidence_idx" ON "signals" USING btree ("evidence_item_id");