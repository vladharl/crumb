// Client-safe event catalog (no "server-only"): the canonical list of webhook
// event types + their display labels. Shared by the server-side delivery code
// (lib/webhooks.ts) and the client settings UI (WebhooksPanel). The runtime
// CrumbEvent payload shapes — and a compile-time check that they stay in sync
// with this list — live in lib/webhooks.ts.

export const EVENT_TYPES = [
  "item.created",
  "item.status_changed",
  "item.reply_created",
  "item.assigned",
  "item.merged",
  "item.external_status_changed",
  "ticket.linked",
  "ticket.unlinked",
  "customer.notified",
  "initiative.updated",
  "initiative.voted",
  "initiative.shipped",
  "changelog.published",
  "capture.created",
  "audit.event",
  "phi.quarantined",
  "phi.resolved",
  "signal.spike",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_LABELS: Record<EventType, string> = {
  "item.created": "Request created",
  "item.status_changed": "Status changed",
  "item.reply_created": "Reply added",
  "item.assigned": "Request assigned",
  "item.merged": "Request merged",
  "item.external_status_changed": "Tracker status changed",
  "ticket.linked": "Ticket linked",
  "ticket.unlinked": "Ticket unlinked",
  "customer.notified": "Customer notified",
  "initiative.updated": "Roadmap item updated",
  "initiative.voted": "Roadmap vote",
  "initiative.shipped": "Roadmap item shipped",
  "changelog.published": "Changelog published",
  "capture.created": "Message waiting in the Inbox",
  "audit.event": "Security log entry",
  "phi.quarantined": "Request quarantined for PHI",
  "phi.resolved": "PHI report resolved",
  "signal.spike": "Feedback spike",
};

export function isEventType(s: string): s is EventType {
  return (EVENT_TYPES as readonly string[]).includes(s);
}
