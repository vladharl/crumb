import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, workspaceUsers } from "@crumb/db";
import { verifySlackSignature } from "@/lib/slack/verify";
import { workspaceForSlackTeam } from "@/lib/slack/install";
import { slackTeammate } from "@/lib/slack/notify";
import { open } from "@/lib/crypto-at-rest";
import { integrationsAllowed } from "@/lib/entitlements";
import { composeItem } from "@/lib/compose";
import { SLACK_SOURCE } from "@/lib/feedback/source";
import { log } from "@/lib/log";
import { openView } from "@/lib/slack/commands";
import {
  author, buildMessageModal, channelName, MESSAGE_MODAL_ID, MESSAGE_SHORTCUT_ID, permalink, plainText, provenance, readMeta, titleFrom,
} from "@/lib/slack/message-capture";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type StateEl = { value?: string; selected_option?: { value?: string } };
type ViewSubmission = {
  type?: string;
  callback_id?: string;
  trigger_id?: string;
  team?: { id?: string };
  user?: { id?: string; username?: string; team_id?: string };
  channel?: { id?: string; name?: string };
  message?: { text?: string; user?: string; ts?: string; user_team?: string; team?: string };
  view?: { callback_id?: string; private_metadata?: string; state?: { values?: Record<string, Record<string, StateEl>> } };
};

// POST /api/integrations/slack/interactivity — receives the `/crumb` modal
// submission, creates the item via composeItem (the vendor already chose the
// account). Slack sends a urlencoded `payload=<json>`; we verify the signature
// over the RAW body first.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifySlackSignature(raw, req.headers.get("x-slack-request-timestamp"), req.headers.get("x-slack-signature"))) {
    return new NextResponse("invalid signature", { status: 401 });
  }

  const payloadRaw = new URLSearchParams(raw).get("payload");
  if (!payloadRaw) return new NextResponse("", { status: 200 });
  let payload: ViewSubmission;
  try {
    payload = JSON.parse(payloadRaw) as ViewSubmission;
  } catch {
    return new NextResponse("", { status: 200 });
  }
  if (payload.type === "message_action" && payload.callback_id === MESSAGE_SHORTCUT_ID) {
    return openMessageForm(payload);
  }
  if (payload.type !== "view_submission") return new NextResponse("", { status: 200 });
  const meta = payload.view?.callback_id === MESSAGE_MODAL_ID ? readMeta(payload.view.private_metadata) : null;

  const values = payload.view?.state?.values ?? {};
  const get = (block: string): string => {
    const el = values[block]?.["v"];
    return (el?.selected_option?.value ?? el?.value ?? "").trim();
  };
  const accountRaw = get("account");
  const type = get("type") || "question";
  const title = get("title");
  const bodyText = get("body");
  const emailIn = get("email").toLowerCase();

  const teamId = payload.team?.id;
  if (!teamId) return new NextResponse("", { status: 200 });
  const ws = await workspaceForSlackTeam(teamId);
  if (!ws || !ws.slackBotToken) return new NextResponse("", { status: 200 });
  // A form opened before a downgrade can't create items after it.
  if (!integrationsAllowed(ws)) {
    return NextResponse.json({
      response_action: "errors",
      errors: { title: "Capturing from Slack is paused on this workspace's current Crumb plan. A Crumb admin can upgrade in Settings, then Billing." },
    });
  }

  // Only this workspace's teammates create items here (as /crumb only opens the
  // form for them), matched by Slack email even if Crumb never DMed them: the
  // item is their Trail entry, and they get no new-submission alert for it.
  const slackUserId = payload.user?.id;
  const [cached] = slackUserId
    ? await db
        .select({ id: workspaceUsers.id })
        .from(workspaceUsers)
        .where(and(eq(workspaceUsers.workspaceId, ws.id), eq(workspaceUsers.slackUserId, slackUserId)))
        .limit(1)
    : [];
  const teammate = cached ?? await slackTeammate({
    workspaceId: ws.id,
    installTeamId: teamId,
    botToken: open(ws.slackBotToken),
    slackUserId,
    userTeamId: teamId, // the same rule /crumb applies
  });
  if (!teammate) {
    return NextResponse.json({ response_action: "errors", errors: { title: "Only teammates in this Crumb workspace can log feedback from Slack." } });
  }

  if (!title || !accountRaw) {
    return NextResponse.json({ response_action: "errors", errors: { title: "Required", account: "Required" } });
  }

  // The select carries an account id; resolve to a name. A typed value (no
  // accounts yet) is treated as a new account name.
  let accountName = accountRaw;
  if (UUID_RE.test(accountRaw)) {
    const [acct] = await db
      .select({ name: accounts.name })
      .from(accounts)
      .where(and(eq(accounts.workspaceId, ws.id), eq(accounts.id, accountRaw)))
      .limit(1);
    if (acct) accountName = acct.name;
  }

  const submitterEmail = emailIn || `slack-${payload.user?.id ?? "unknown"}@slack.invalid`;
  const r = await composeItem({
    workspaceId: ws.id,
    accountName,
    submitterEmail,
    submitterName: payload.user?.username,
    type,
    title,
    body: meta ? [bodyText, provenance({ channel: meta.channel, authorName: meta.author, permalink: meta.permalink, external: meta.external })].filter(Boolean).join("\n\n") : bodyText,
    sourceUrl: meta?.permalink ?? null,
    // The customer never opted into Crumb's loop here: don't auto-email them.
    source: SLACK_SOURCE,
    actorWorkspaceUserId: teammate.id,
  });
  if (!r.ok) {
    log.warn("slack compose failed", { scope: "crumb/slack", error: r.error });
    return NextResponse.json({ response_action: "errors", errors: { title: r.error } });
  }
  return NextResponse.json({ response_action: "clear" });
}

// The "Log to Crumb" message shortcut: the /crumb form, filled from the
// message (title from its first line, the text as details, the author's email
// and account when Crumb knows them). Same teammate rule as /crumb: the person
// running it must be in this Crumb workspace, even in a Slack Connect channel.
async function openMessageForm(payload: ViewSubmission): Promise<NextResponse> {
  const teamId = payload.team?.id ?? payload.user?.team_id;
  const triggerId = payload.trigger_id;
  if (!teamId || !triggerId) return new NextResponse("", { status: 200 });
  const ws = await workspaceForSlackTeam(teamId);
  if (!ws || !ws.slackBotToken || !integrationsAllowed(ws)) return new NextResponse("", { status: 200 });
  const botToken = open(ws.slackBotToken);
  const teammate = await slackTeammate({
    workspaceId: ws.id, installTeamId: teamId, botToken,
    slackUserId: payload.user?.id, userTeamId: payload.user?.team_id ?? teamId,
  });
  if (!teammate) {
    await openView(botToken, triggerId, notice("Only teammates in this Crumb workspace can log messages to Crumb."));
    return new NextResponse("", { status: 200 });
  }

  const msg = payload.message ?? {};
  const channel = payload.channel?.id;
  const [link, who, chName] = await Promise.all([
    channel && msg.ts ? permalink(botToken, channel, msg.ts) : null,
    msg.user ? author(botToken, msg.user) : null,
    payload.channel?.name ? payload.channel.name : channel ? channelName(botToken, channel) : null,
  ]);
  const external = !!who?.teamId && who.teamId !== teamId;
  // The customer's own account, when the author is someone Crumb already knows.
  const [known] = who?.email
    ? await db.select({ accountId: accountUsers.accountId }).from(accountUsers)
        .where(and(eq(accountUsers.workspaceId, ws.id), eq(accountUsers.email, who.email))).limit(1)
    : [];
  const [teamRow] = who?.email
    ? await db.select({ id: workspaceUsers.id }).from(workspaceUsers)
        .where(and(eq(workspaceUsers.workspaceId, ws.id), sql`lower(${workspaceUsers.email}) = ${who.email}`)).limit(1)
    : [];
  const authorIsTeammate = !!teamRow;
  const accountRows = await db.select({ id: accounts.id, name: accounts.name }).from(accounts)
    .where(eq(accounts.workspaceId, ws.id)).limit(100);
  const text = msg.text ?? "";
  const r = await openView(botToken, triggerId, buildMessageModal(accountRows, {
    title: titleFrom(text),
    body: plainText(text),
    // A teammate's own message: the form asks for the customer's email instead.
    email: who?.email && !authorIsTeammate ? who.email : null,
    accountId: known?.accountId ?? null,
    meta: { permalink: link, channel: chName ?? null, author: who?.name ?? null, external },
  }));
  if (!r.ok) log.error("slack message form failed", { scope: "crumb/slack", error: r.error });
  return new NextResponse("", { status: 200 });
}

function notice(text: string): unknown {
  return { type: "modal", title: { type: "plain_text", text: "Crumb" }, close: { type: "plain_text", text: "OK" }, blocks: [{ type: "section", text: { type: "plain_text", text } }] };
}
