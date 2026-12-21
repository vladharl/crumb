CREATE TABLE IF NOT EXISTS "signal_evals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" varchar(120) NOT NULL,
	"status" varchar(10) DEFAULT 'queued' NOT NULL,
	"rows" jsonb NOT NULL,
	"result" jsonb,
	"error" text,
	"taxonomy_version" integer DEFAULT 0 NOT NULL,
	"by_workspace_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signal_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"signal_id" uuid NOT NULL,
	"via" varchar(10) NOT NULL,
	"ai_topic_id" uuid,
	"ai_topic_name" varchar(80),
	"human_topic_id" uuid,
	"human_topic_name" varchar(80),
	"topic_right" boolean NOT NULL,
	"ai_sentiment" double precision,
	"human_sentiment" integer,
	"taxonomy_version" integer DEFAULT 0 NOT NULL,
	"by_workspace_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "sentiment_source" varchar(8);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_evals" ADD CONSTRAINT "signal_evals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_evals" ADD CONSTRAINT "signal_evals_by_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("by_workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_reviews" ADD CONSTRAINT "signal_reviews_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_reviews" ADD CONSTRAINT "signal_reviews_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_reviews" ADD CONSTRAINT "signal_reviews_ai_topic_id_signal_topics_id_fk" FOREIGN KEY ("ai_topic_id") REFERENCES "public"."signal_topics"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_reviews" ADD CONSTRAINT "signal_reviews_human_topic_id_signal_topics_id_fk" FOREIGN KEY ("human_topic_id") REFERENCES "public"."signal_topics"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_reviews" ADD CONSTRAINT "signal_reviews_by_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("by_workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signal_evals_ws_idx" ON "signal_evals" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signal_reviews_ws_time_idx" ON "signal_reviews" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signal_reviews_signal_idx" ON "signal_reviews" USING btree ("signal_id");