CREATE TABLE IF NOT EXISTS "signal_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" varchar(16) NOT NULL,
	"name" varchar(80) NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret" text,
	"cursor" text,
	"status" varchar(12) DEFAULT 'active' NOT NULL,
	"error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"syncing_since" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source_id" uuid,
	"kind" varchar(16) NOT NULL,
	"external_id" text NOT NULL,
	"channel" varchar(12) DEFAULT 'production' NOT NULL,
	"title" text,
	"body" text NOT NULL,
	"lang" varchar(8),
	"rating" integer,
	"author" text,
	"url" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"platform" varchar(12),
	"app_version" varchar(40),
	"os_version" varchar(40),
	"device" varchar(80),
	"country" varchar(8),
	"account_id" uuid,
	"item_id" uuid,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signals_ws_kind_external_uniq" UNIQUE("workspace_id","kind","external_id")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_sources" ADD CONSTRAINT "signal_sources_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signals" ADD CONSTRAINT "signals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signals" ADD CONSTRAINT "signals_source_id_signal_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."signal_sources"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signals" ADD CONSTRAINT "signals_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signals" ADD CONSTRAINT "signals_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signal_sources_ws_idx" ON "signal_sources" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_ws_time_idx" ON "signals" USING btree ("workspace_id","occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_ws_version_idx" ON "signals" USING btree ("workspace_id","platform","app_version");--> statement-breakpoint
-- Requests count as signals too (kind "crumb"), so topics, spikes and release
-- compare see widget feedback beside store reviews. The signals cron calls this
-- for recent requests; the migration runs it once over all of them.
CREATE OR REPLACE FUNCTION crumb_mirror_items(since timestamptz) RETURNS integer
LANGUAGE sql AS $$
  WITH ins AS (
    INSERT INTO signals (workspace_id, kind, external_id, channel, title, body, lang, occurred_at,
                         platform, app_version, device, account_id, item_id, meta)
    SELECT i.workspace_id, 'crumb', i.id::text,
           CASE WHEN lower(coalesce(i.context->>'channel', '')) = 'beta' THEN 'beta' ELSE 'production' END,
           i.title, i.body, i.detected_lang, i.created_at,
           CASE
             WHEN i.context->>'platform' IN ('ios', 'android', 'web') THEN i.context->>'platform'
             WHEN i.context ? 'user_agent' THEN 'web'
             ELSE NULL
           END,
           left(i.context->>'app_version', 40), left(i.context->>'device', 80), i.account_id, i.id,
           jsonb_strip_nulls(jsonb_build_object('type', i.type, 'source', i.source))
    FROM items i
    WHERE i.created_at >= since
    ON CONFLICT (workspace_id, kind, external_id) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::int FROM ins
$$;
--> statement-breakpoint
SELECT crumb_mirror_items('-infinity');
