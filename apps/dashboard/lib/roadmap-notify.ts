import "server-only";
import { eq } from "drizzle-orm";
import { db, roadmapFollows, accountUsers, type Workspace } from "@crumb/db";
import { sendRoadmapUpdateNotification } from "./email";
import { notifyAccountChannels } from "./notify/account-channel";
import { notifyPublicFollowers } from "./public-follows";
import { customerNotifyPlan, type NotifyPlan } from "./notify/customer-plan";
import { WIDGET_SOURCE } from "./feedback/source";
import { log } from "./log";
import { cleanLocale } from "./i18n/locales";
import { publicStrings } from "./i18n/public";

export type RoadmapLane = "now" | "next" | "later";

// May this customer get roadmap email (an initiative they follow or asked for
// moved or shipped)? The shared customer rule (lib/notify/customer-plan), with
// roadmap updates as the per-kind switch. Followers follow from the widget's
// roadmap, hence the widget source by default; an asker passes their item's.
// Whether email is set up at all is the caller's to check.
export function roadmapEmailPlan(
  p: { email: string; unsubscribedAll: boolean; notifyRoadmap: boolean },
  source: string | null = WIDGET_SOURCE,
  emailOthers = false, // workspaces.email_other_sources
): NotifyPlan {
  return customerNotifyPlan({
    source,
    submitterEmail: p.email,
    unsubscribedAll: p.unsubscribedAll,
    notifyReplies: p.notifyRoadmap,
    notifyStatus: p.notifyRoadmap,
    emailConfigured: true,
    emailOthers,
  }).status;
}

// Email everyone following an initiative that it changed on the public
// roadmap: customers who follow it in the widget, then visitors who follow it
// from the public roadmap page, minus any address the first pass emailed, so
// nobody hears about one move twice. Best-effort, fire-and-forget — never
// blocks the vendor's edit.
export async function notifyRoadmapFollowers(
  workspace: Pick<Workspace, "id" | "slug" | "name" | "productUrl" | "accent" | "locale">,
  initiativeId: string,
  initiativeName: string,
  lane: RoadmapLane,
  origin: string | null,
): Promise<void> {
  const told = new Set<string>();
  // English for chat cards (Slack, Teams); each email in its reader's language.
  const change = publicStrings("en").movedTo(publicStrings("en").lanes[lane]);
  try {
    const followers = await db
      .select({
        id: accountUsers.id,
        accountId: accountUsers.accountId,
        email: accountUsers.email,
        notifyRoadmap: accountUsers.notifyRoadmap,
        unsubscribedAll: accountUsers.unsubscribedAll,
        unsubToken: accountUsers.unsubToken,
        locale: accountUsers.locale,
      })
      .from(roadmapFollows)
      .innerJoin(accountUsers, eq(accountUsers.id, roadmapFollows.accountUserId))
      .where(eq(roadmapFollows.initiativeId, initiativeId));
    // Honor each follower's prefs (muted, roadmap updates off, no real address).
    const recipients = followers.filter(f => roadmapEmailPlan(f).willEmail);
    for (const f of recipients) told.add(f.email.trim().toLowerCase());
    await Promise.all(recipients.map(f => {
      const locale = cleanLocale(f.locale) ?? cleanLocale(workspace.locale) ?? "en";
      const t = publicStrings(locale);
      return sendRoadmapUpdateNotification({
      locale,
      to: f.email,
      workspaceName: workspace.name,
      initiativeName,
      change: t.movedTo(t.lanes[lane]),
      productUrl: workspace.productUrl,
      accent: workspace.accent,
      unsubscribeUrl: origin ? `${origin}/api/v1/unsubscribe?u=${f.id}&t=${f.unsubToken}&scope=roadmap` : null,
      });
    }));

    // Customer-side chat: one card per distinct account that has a follower.
    const accountIds = Array.from(new Set(recipients.map(f => f.accountId)));
    for (const accountId of accountIds) {
      void notifyAccountChannels(accountId, {
        kind: "roadmap_update",
        initiativeName,
        change,
        url: workspace.productUrl ?? null,
      }, "roadmap");
    }
  } catch (err) {
    log.error("roadmap follower notify failed", { scope: "crumb/roadmap", err });
  }

  // Never throws.
  await notifyPublicFollowers({
    workspaceId: workspace.id,
    initiativeId,
    kind: "roadmap_move",
    title: initiativeName,
    summary: change,
    lane,
    url: origin ? `${origin}/${workspace.slug}/roadmap` : null,
    skip: told,
  });
}
