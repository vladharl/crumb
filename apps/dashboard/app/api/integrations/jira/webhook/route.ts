import { NextResponse } from "next/server";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { db, itemTickets, workspaces } from "@crumb/db";
import { fixVersionsLabel, issueUid, statusCategory, verifyWebhook, verifyWebhookToken } from "@/lib/integrations/jira";
import { isCloud } from "@/lib/tier";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { log } from "@/lib/log";
import { byTicket, syncExternalStatus } from "@/lib/item-tickets";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Jira webhook. Status sync only — when a linked Issue's status changes,
// update the matching item's external_status (and emit
// item.external_status_changed).
//
// Atlassian fires `jira:issue_updated` on any field change. We filter to
// status changes by inspecting the `changelog.items` array for an entry
// whose `field` is "status".
//
// Project keys and issue ids repeat across Jira sites, so every delivery is
// scoped to workspaces connected to the site it came from: the origin of
// `issue.self`, the same site URL stored as jiraSiteUrl at connect / token
// refresh.
//  - The webhook each Cloud install registers (ensureWebhook in
//    lib/integrations/jira.ts) posts to ?ws=<workspaceId>&t=<token>. A valid
//    token limits the update to that workspace's items, while it is still on
//    that site: a site it left keeps posting here until that webhook lapses.
//  - A manual admin webhook signed with the deployment-wide
//    JIRA_WEBHOOK_SECRET (self-host) reaches every workspace on the site.
//    Cloud refuses it: every tenant would need that secret, and with it could
//    sign an event naming another tenant's site.
//
// Within that scope an item matches on the issue's id on that site (issueUid),
// which a move to another project keeps (PROJ-7 becomes NEW-3), and takes the
// current key and its browse URL. Rows linked before that id was stored match
// once on what they hold, the bare issue id or (older still) the key, and only
// with a link on this site; they get the id then.

type JiraWebhookEvent = {
  webhookEvent: string;
  issue?: {
    id?: string;
    key: string;
    self?: string; // "https://<site>.atlassian.net/rest/api/2/issue/10002"
    fields?: {
      status?: { name?: string; statusCategory?: { key?: string } };
      project?: { key?: string };
      fixVersions?: Array<{ name: string; released?: boolean }>;
    };
  };
  changelog?: {
    items: Array<{ field: string; toString?: string | null }>;
  };
};

export async function POST(req: Request) {
  const raw = await req.text();
  const params = new URL(req.url).searchParams;
  const workspaceId = params.get("ws");
  const authed = workspaceId !== null
    ? verifyWebhookToken(workspaceId, params.get("t"))
    : !isCloud() && verifyWebhook(raw, req.headers.get("x-hub-signature"));
  if (!authed) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 400 });
  }
  // Rate-limit after auth, per workspace: every tenant's deliveries arrive from
  // Atlassian's shared egress IPs, so an IP key would let one tenant starve others.
  const rl = await checkRateLimitAsync(`jira-webhook:${workspaceId ?? callerIpFromRequest(req)}`);
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);

  let event: JiraWebhookEvent;
  try {
    event = JSON.parse(raw) as JiraWebhookEvent;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  if (event.webhookEvent !== "jira:issue_updated") {
    return NextResponse.json({ received: true });
  }

  const key = event.issue?.key;
  const self = event.issue?.self;
  if (!key || !self || !URL.canParse(self)) return NextResponse.json({ received: true });
  const site = new URL(self).origin;
  const issueId = event.issue?.id;

  // Pull the new status either from the changelog (preferred — it has the
  // actual transition) or fall back to issue.fields.status.name.
  const fields = event.issue?.fields;
  const statusChange = event.changelog?.items.find(i => i.field === "status");
  const newStatus = statusChange?.toString ?? event.issue?.fields?.status?.name ?? null;

  // A link made on this site (or one that never had a URL).
  const onSite = or(isNull(itemTickets.url), sql`starts_with(${itemTickets.url}, ${`${site}/`})`)!;
  try {
    const connected = await db
      .select({ id: workspaces.id, site: workspaces.jiraSiteUrl, cloudId: workspaces.jiraCloudId })
      .from(workspaces)
      .where(workspaceId !== null ? eq(workspaces.id, workspaceId) : eq(workspaces.jiraSiteUrl, site));
    for (const ws of connected) {
      if (!ws.site || !URL.canParse(ws.site) || new URL(ws.site).origin !== site) continue;
      const uid = issueId && ws.cloudId ? issueUid(ws.cloudId, issueId) : null;
      await syncExternalStatus(and(
        eq(itemTickets.workspaceId, ws.id),
        eq(itemTickets.provider, "jira"),
        or(
          byTicket(uid, and(eq(itemTickets.ticketKey, key), onSite)!),
          issueId ? and(eq(itemTickets.ticketUid, issueId), onSite) : undefined,
        ),
      ), newStatus, {
        uid, key, url: `${site}/browse/${key}`,
        ...(fields?.status ? { statusCategory: statusCategory(fields.status.statusCategory?.key) } : {}),
        ...(fields?.project?.key ? { project: fields.project.key } : {}),
        ...(fields && "fixVersions" in fields ? { release: fixVersionsLabel(fields.fixVersions).release } : {}),
      });
    }
  } catch (err) {
    log.error("jira webhook DB update failed", { scope: "crumb/jira", key, err });
    return NextResponse.json({ error: "handler_failed" }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
