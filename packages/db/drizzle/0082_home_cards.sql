ALTER TABLE "workspace_users" ADD COLUMN "home_pin" text;--> statement-breakpoint
ALTER TABLE "workspace_users" ADD COLUMN "home_order" text[];--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "home_cards" text[];