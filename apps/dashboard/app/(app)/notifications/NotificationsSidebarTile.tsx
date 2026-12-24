import type { SessionUser } from "@/lib/auth";
import Link from "next/link";
import { Card, CardHead, StatusDot } from "@crumb/ui";
import { db, notificationPreferences, type WorkspaceUser } from "@crumb/db";
import { eq } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { previewDigest } from "@/lib/vendor-notify";
import { can, may } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";
import { PreferencesCard, type PrefsState } from "./PreferencesCard";

async function loadPreferences(user: Pick<SessionUser, "id" | "role" | "perms">): Promise<PrefsState & { lastDigestAt: Date | null }> {
  const [row] = await db
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.workspaceUserId, user.id))
    .limit(1);
  // No saved row: the defaults the nudges apply (lib/vendor-notify.ts), which
  // keep new-submission alerts to admins.
  if (!row) {
    return {
      digestFrequency: "daily",
      newSubmissionRealtime: may(user, "settings.manage"),
      assignedRealtime: true,
      replyRealtime: true,
      mentionRealtime: true,
      insightAlertsRealtime: true,
      delivery: "email",
      lastDigestAt: null,
    };
  }
  return {
    digestFrequency: (row.digestFrequency as PrefsState["digestFrequency"]),
    newSubmissionRealtime: row.newSubmissionRealtime,
    assignedRealtime: row.assignedRealtime,
    replyRealtime: row.replyRealtime,
    mentionRealtime: row.mentionRealtime,
    insightAlertsRealtime: row.insightAlertsRealtime,
    delivery: (row.delivery as PrefsState["delivery"]),
    lastDigestAt: row.lastDigestAt,
  };
}

export async function NotificationsSidebarTile() {
  const { workspace, user } = await getActiveSession();
  const { lastDigestAt, ...prefs } = await loadPreferences(user);
  // The same sections the digest email would carry right now.
  const digest = await previewDigest(workspace.id, { id: user.id, frequency: prefs.digestFrequency, lastDigestAt, hideArr: !can(await getPerms(), "arr.view") });

  const headline = digest.sections.length === 0
    ? "Nothing to report yet. Quiet day."
    : digest.waiting > 0
      ? `${digest.waiting} ${digest.waiting === 1 ? "request needs" : "requests need"} a reply.`
      : "Nothing waiting on your team.";

  return (
    <div className="col gap-4">
      <PreferencesCard initial={prefs} slackInstalled={!!workspace.slackBotToken} />

      <Card>
        <CardHead title="Digest preview" />
        <div className="card-body col gap-3">
          <div className="text-xs muted">
            {prefs.digestFrequency === "off"
              ? "Your digest is off. This is what it would say."
              : `What your next ${prefs.digestFrequency} digest says right now.`}
          </div>
          <div className="display" style={{ fontSize: 22, lineHeight: 1.25 }}>{headline}</div>
          {digest.sections.length > 0 && (
            <div className="col gap-2 text-sm">
              {digest.sections.map(s => (
                <div key={s.heading} className="row gap-3 center">
                  <StatusDot status="open" />
                  <span className="grow truncate">{s.heading}</span>
                  <span className="muted">{s.total}</span>
                </div>
              ))}
            </div>
          )}
          <Link href="/inbox" className="btn sm" style={{ alignSelf: "flex-start", textDecoration: "none" }}>
            Open inbox →
          </Link>
        </div>
      </Card>
    </div>
  );
}
