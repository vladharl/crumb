CREATE TABLE IF NOT EXISTS "notice_recipients" (
	"notice_id" uuid NOT NULL,
	"account_user_id" uuid NOT NULL,
	"own_item_id" uuid,
	"lang" varchar(8) DEFAULT 'en' NOT NULL,
	"state" varchar(12) DEFAULT 'pending' NOT NULL,
	"note" text,
	"done_at" timestamp with time zone,
	CONSTRAINT "notice_recipients_notice_id_account_user_id_pk" PRIMARY KEY("notice_id","account_user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"to_status" varchar(16) NOT NULL,
	"message" text,
	"audience" varchar(16) DEFAULT 'requesters' NOT NULL,
	"channel" varchar(16) DEFAULT 'email' NOT NULL,
	"state" varchar(16) DEFAULT 'queued' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "account_users" ADD COLUMN "locale" varchar(16);--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "notices" jsonb;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "notice_recipients" ADD CONSTRAINT "notice_recipients_notice_id_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."notices"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "notice_recipients" ADD CONSTRAINT "notice_recipients_account_user_id_account_users_id_fk" FOREIGN KEY ("account_user_id") REFERENCES "public"."account_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "notice_recipients" ADD CONSTRAINT "notice_recipients_own_item_id_items_id_fk" FOREIGN KEY ("own_item_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "notices" ADD CONSTRAINT "notices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "notices" ADD CONSTRAINT "notices_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "notices" ADD CONSTRAINT "notices_created_by_workspace_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notice_recipients_pending_idx" ON "notice_recipients" USING btree ("notice_id","state");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notices_workspace_idx" ON "notices" USING btree ("workspace_id","created_at");