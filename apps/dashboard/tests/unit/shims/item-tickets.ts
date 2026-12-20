import { sql } from "drizzle-orm";
import { db } from "@crumb/db";

// Tests seed items with the legacy items.external_* columns. Copy those into
// item_tickets the way migration 0042 backfilled real rows, so the webhooks
// (which read item_tickets) see them.
export async function mirrorTickets(itemId: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO item_tickets (workspace_id, item_id, provider, ticket_key, ticket_uid, url, status, synced_at)
    SELECT workspace_id, id, external_provider, external_ticket_id, external_ticket_uid, external_ticket_url, external_status, external_synced_at
    FROM items WHERE id = ${itemId} AND external_provider IS NOT NULL AND external_ticket_id IS NOT NULL
    ON CONFLICT DO NOTHING`);
}
