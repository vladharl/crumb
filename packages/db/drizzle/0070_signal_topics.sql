CREATE TABLE IF NOT EXISTS "signal_taxonomy_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"note" text NOT NULL,
	"by_workspace_user_id" uuid,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signal_taxonomy_ws_version_uniq" UNIQUE("workspace_id","version")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signal_topics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" varchar(80) NOT NULL,
	"description" text,
	"status" varchar(10) DEFAULT 'active' NOT NULL,
	"origin" varchar(8) DEFAULT 'human' NOT NULL,
	"centroid" vector(1024),
	"centroid_n" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "embedding" vector(1024);--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "sentiment" double precision;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "topic_id" uuid;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "topic_score" double precision;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "topic_source" varchar(8);--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "aspects" jsonb;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "gist" text;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "embedded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_taxonomy_versions" ADD CONSTRAINT "signal_taxonomy_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_taxonomy_versions" ADD CONSTRAINT "signal_taxonomy_versions_by_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("by_workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_topics" ADD CONSTRAINT "signal_topics_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_topics" ADD CONSTRAINT "signal_topics_parent_id_signal_topics_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."signal_topics"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signal_topics_ws_idx" ON "signal_topics" USING btree ("workspace_id","parent_id");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signals" ADD CONSTRAINT "signals_topic_id_signal_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."signal_topics"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_ws_topic_idx" ON "signals" USING btree ("workspace_id","topic_id","occurred_at");--> statement-breakpoint
-- The AI queue: signals not yet embedded, oldest first.
CREATE INDEX IF NOT EXISTS "signals_unembedded_idx" ON "signals" ("workspace_id", "created_at") WHERE "embedded_at" IS NULL;
