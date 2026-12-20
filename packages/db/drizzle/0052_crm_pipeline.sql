CREATE TABLE IF NOT EXISTS "crm_opportunities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"account_id" uuid,
	"provider" varchar(16) NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"stage" text,
	"stage_kind" varchar(8) DEFAULT 'open' NOT NULL,
	"amount_cents" bigint DEFAULT 0 NOT NULL,
	"close_date" timestamp with time zone,
	"is_renewal" boolean DEFAULT false NOT NULL,
	"url" text,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_opportunities_ext_uniq" UNIQUE("workspace_id","provider","external_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_writebacks" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"provider" varchar(16) NOT NULL,
	"external_id" text,
	"hash" varchar(64) NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_writebacks_item_id_provider_pk" PRIMARY KEY("item_id","provider")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "item_opportunities" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"linked_by" uuid,
	"source" varchar(16) DEFAULT 'manual' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_opportunities_item_id_opportunity_id_pk" PRIMARY KEY("item_id","opportunity_id")
);
--> statement-breakpoint
ALTER TABLE "account_users" ADD COLUMN "external_crm_id" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "parent_account_id" uuid;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "renewal_date" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "crm_sync" jsonb;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "crm_opportunities" ADD CONSTRAINT "crm_opportunities_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "crm_opportunities" ADD CONSTRAINT "crm_opportunities_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "crm_writebacks" ADD CONSTRAINT "crm_writebacks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "crm_writebacks" ADD CONSTRAINT "crm_writebacks_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "item_opportunities" ADD CONSTRAINT "item_opportunities_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "item_opportunities" ADD CONSTRAINT "item_opportunities_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "item_opportunities" ADD CONSTRAINT "item_opportunities_opportunity_id_crm_opportunities_id_fk" FOREIGN KEY ("opportunity_id") REFERENCES "public"."crm_opportunities"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "item_opportunities" ADD CONSTRAINT "item_opportunities_linked_by_workspace_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_opportunities_account_idx" ON "crm_opportunities" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_opportunities_opp_idx" ON "item_opportunities" USING btree ("opportunity_id");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "accounts" ADD CONSTRAINT "accounts_parent_account_id_accounts_id_fk" FOREIGN KEY ("parent_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
