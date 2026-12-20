CREATE TABLE IF NOT EXISTS "billing_customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" varchar(16) NOT NULL,
	"external_id" text NOT NULL,
	"name" text,
	"email" text,
	"arr_cents" bigint DEFAULT 0 NOT NULL,
	"currency" varchar(3),
	"account_id" uuid,
	"match" varchar(8),
	"ignored" boolean DEFAULT false NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_customers_ext_uniq" UNIQUE("workspace_id","provider","external_id")
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "billing_stripe_key" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "billing_stripe_connected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "billing_stripe_synced_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "billing_customers" ADD CONSTRAINT "billing_customers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "billing_customers" ADD CONSTRAINT "billing_customers_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "billing_customers_account_idx" ON "billing_customers" USING btree ("account_id");