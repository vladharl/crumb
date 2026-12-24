CREATE INDEX IF NOT EXISTS "account_users_account_idx" ON "account_users" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_notifications_account_user_idx" ON "customer_notifications" USING btree ("account_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_submitter_idx" ON "items" USING btree ("submitter_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_initiative_idx" ON "items" USING btree ("initiative_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_assignee_idx" ON "items" USING btree ("assignee_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_workspace_created_idx" ON "items" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "replies_account_user_idx" ON "replies" USING btree ("account_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_item_idx" ON "signals" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_account_idx" ON "signals" USING btree ("account_id");