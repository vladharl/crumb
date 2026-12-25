// Where an item came from, and who we may auto-email about it. Pure (no DB /
// server-only) so it's shared by server mutations and the changelog fan-out.
//
// Auto-notification (status changes, vendor replies, ship announcements) is
// reserved for customers who raised their feedback THROUGH THE WIDGET — an owned
// channel they opted into. Customers pulled in from external tools (Gong,
// Zendesk, Intercom, Freshdesk, Freshchat) — or forwarded in from email/Slack —
// never opted into Crumb's loop, so we don't surprise them with email; the vendor
// follows up in the original tool, or the customer hears it if they later adopt
// the widget. Legacy items (source NULL, predating connectors + this rule) were
// widget-submitted, so they remain notifiable. Dashboard Compose also leaves it
// NULL on purpose: the vendor is logging what a customer wrote in to say, and
// the Compose form tells them that customer will be emailed.

export const WIDGET_SOURCE = "widget";

// Vendor-entered on a customer's behalf from outside the dashboard: the Slack
// /crumb command and an MCP client's create_item tool. That customer never
// opted into Crumb's loop, so these must stay explicit sources (a missing
// source reads as a legacy widget item and auto-emails them). "slack" is the
// same value Slack message captures carry.
export const SLACK_SOURCE = "slack";
export const MCP_SOURCE = "mcp";
// Logged by a sales or support rep from a Salesforce record (the Crumb app).
export const SALESFORCE_SOURCE = "salesforce";
// Logged by a rep from an email in Outlook (Crumb for Outlook add-in).
export const OUTLOOK_SOURCE = "outlook";

// Inbound feedback connectors (the pulled sources). Mirrors FEEDBACK_PROVIDERS.
// GitHub and Discord community posts come in the same way; their authors have
// no real email address to write to.
export const PULLED_CONNECTOR_SOURCES = new Set(["gong", "zendesk", "intercom", "freshdesk", "freshchat", "pendo", "qualtrics", "github", "discord", "servicenow"]);

export function isPulledConnectorSource(source: string | null | undefined): boolean {
  return source != null && PULLED_CONNECTOR_SOURCES.has(source);
}

// May we auto-email the submitter of an item with this source? Only widget-origin
// (explicit "widget") and legacy NULL items qualify; every explicit non-widget
// source (connectors, email/slack/extension captures, Slack /crumb, MCP) is
// excluded.
// A post on the public ideas portal qualifies too: its author signed in there
// by email to post it.
export const PORTAL_SOURCE = "portal";

// Crumb Line (lib/line): the customer talked to the team's own assistant and
// was asked for an email to hear back, so they opted in. Someone who gave no
// email has a placeholder address the email door refuses.
export const LINE_SOURCE = "line";

// `others` is the workspace's own choice (workspaces.email_other_sources, off by
// default) to email customers from connected tools and files too.
export function autoNotifiesSubmitter(source: string | null | undefined, others = false): boolean {
  return others || source == null || source === WIDGET_SOURCE || source === PORTAL_SOURCE || source === LINE_SOURCE;
}
