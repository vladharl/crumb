CREATE TABLE IF NOT EXISTS "access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"workspace_user_id" uuid NOT NULL,
	"permission" varchar(40) NOT NULL,
	"granted_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"workspace_user_id" uuid NOT NULL,
	"permission" varchar(40) NOT NULL,
	"days" integer,
	"why" text DEFAULT '' NOT NULL,
	"status" varchar(12) DEFAULT 'open' NOT NULL,
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "access_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"period" varchar(8) NOT NULL,
	"decisions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"record" jsonb,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_by_name" text,
	"finished_at" timestamp with time zone,
	CONSTRAINT "access_reviews_ws_period_uniq" UNIQUE("workspace_id","period")
);
--> statement-breakpoint
ALTER TABLE "custom_roles" ADD COLUMN "allow" text[];--> statement-breakpoint
ALTER TABLE "custom_roles" ADD COLUMN "built_in" varchar(16);--> statement-breakpoint
ALTER TABLE "workspace_users" ADD COLUMN "is_owner" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_users" ADD COLUMN "role_set_here" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_users" ADD COLUMN "access_ends_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_workspace_user_id_workspace_users_id_fk" FOREIGN KEY ("workspace_user_id") REFERENCES "public"."workspace_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_reviews" ADD CONSTRAINT "access_reviews_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "access_grants_user_idx" ON "access_grants" USING btree ("workspace_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "access_grants_live_uniq" ON "access_grants" USING btree ("workspace_user_id","permission") WHERE ended_at IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "access_requests_ws_idx" ON "access_requests" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "access_requests_open_uniq" ON "access_requests" USING btree ("workspace_user_id","permission") WHERE status = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "custom_roles_ws_built_in_uniq" ON "custom_roles" USING btree ("workspace_id","built_in") WHERE built_in IS NOT NULL;--> statement-breakpoint
-- Nobody loses access: every teammate with full admin access becomes an owner.
UPDATE "workspace_users" SET "is_owner" = true WHERE "role" = 'admin' AND "custom_role_id" IS NULL AND "deactivated_at" IS NULL;--> statement-breakpoint
-- A workspace where the only admins have a custom role still gets one owner.
UPDATE "workspace_users" u SET "is_owner" = true, "custom_role_id" = NULL WHERE u."id" IN (
  SELECT DISTINCT ON ("workspace_id") "id" FROM "workspace_users" a
  WHERE a."role" = 'admin' AND a."deactivated_at" IS NULL
    AND NOT EXISTS (SELECT 1 FROM "workspace_users" o WHERE o."workspace_id" = a."workspace_id" AND o."is_owner")
  ORDER BY "workspace_id", "created_at");--> statement-breakpoint
-- The list of people who may open hidden health information becomes extra access.
INSERT INTO "access_grants" ("workspace_id", "workspace_user_id", "permission", "granted_by_name")
SELECT w."id", u."id", 'phi.open', 'Privacy settings' FROM "workspaces" w
JOIN "workspace_users" u ON u."workspace_id" = w."id" AND u."id"::text = ANY(w."phi_reviewer_ids"::text[]) AND NOT u."is_owner";--> statement-breakpoint
-- Viewers could see ARR, download and watch recordings until now, and new ones
-- can't. The ones here keep it, as extra access that shows on their page.
INSERT INTO "access_grants" ("workspace_id", "workspace_user_id", "permission", "granted_by_name")
SELECT u."workspace_id", u."id", p, 'The old Viewer role' FROM "workspace_users" u
CROSS JOIN unnest(ARRAY['arr.view', 'data.export', 'recordings.view']) p
WHERE u."role" = 'viewer' AND u."custom_role_id" IS NULL;--> statement-breakpoint
-- Support and Owner are built-in names now, so a custom role with one gets a name of its own.
UPDATE "custom_roles" SET "name" = "name" || ' (custom)' WHERE lower("name") IN ('owner', 'admin', 'pm', 'support', 'viewer');--> statement-breakpoint
-- Custom roles now list what they allow: what they could do until today.
UPDATE "custom_roles" r SET "allow" = ARRAY(
  SELECT p FROM unnest(
    ARRAY['arr.view', 'data.export', 'recordings.view']
    || CASE WHEN r."base_role" IN ('admin', 'pm') THEN ARRAY['requests.edit', 'roadmap.edit', 'customers.edit', 'accounts.import', 'fixes.approve'] ELSE ARRAY[]::text[] END
    || CASE WHEN r."base_role" = 'admin' THEN ARRAY['rules.manage', 'connections.manage', 'keys.create', 'settings.manage', 'team.manage', 'billing.manage', 'security.manage'] ELSE ARRAY[]::text[] END
    || CASE WHEN r."base_role" = 'admin' AND cardinality(coalesce(w."phi_reviewer_ids", '{}')) = 0 THEN ARRAY['phi.open'] ELSE ARRAY[]::text[] END
  ) p WHERE p <> ALL(r."deny"))
FROM "workspaces" w WHERE w."id" = r."workspace_id";
