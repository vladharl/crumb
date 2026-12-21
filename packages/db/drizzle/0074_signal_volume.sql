-- Signals at volume: the AI read step looks for embedded, unread signals in
-- arrival order (lib/signals/process.ts). Without this it scans the
-- workspace's signals on every batch.
CREATE INDEX IF NOT EXISTS "signals_unread_idx" ON "signals" ("workspace_id", "created_at") WHERE "read_at" IS NULL AND "embedded_at" IS NOT NULL;
