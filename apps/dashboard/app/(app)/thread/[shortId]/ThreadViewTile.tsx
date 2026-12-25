import { loadPhiPanel } from "@/lib/privacy/phi-panel";
import { notFound } from "next/navigation";
import { getActiveSession } from "@/lib/server";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";
import { ticketSuggestionConfigured } from "@/lib/ai/ticket";
import { isDemo } from "@/lib/demo";
import { replyConfigured } from "@/lib/ai/reply";
import { hasFeature } from "@/lib/entitlements";
import { UpgradeNotice } from "@/components/UpgradeNotice";
import { ThreadView } from "./ThreadView";
import { loadThread } from "./load";

export async function ThreadViewTile({ shortId }: { shortId: string }) {
  // Opt-in server timing for diagnosing "thread is slow to open" on a real
  // deployment (dev slowness is just on-demand route compilation). Set
  // CRUMB_PERF_LOG=1 and tail the server log: a high `load` ms points at DB
  // latency / pool contention, a low one means the cost is elsewhere (RSC
  // stream, CPU). Zero overhead when the env var is unset.
  const perf = process.env.CRUMB_PERF_LOG ? performance.now() : 0;
  const { workspace, user } = await getActiveSession();
  const sessionAt = perf ? performance.now() : 0;
  const canManageInitiatives = may(user, "requests.edit");
  const [loaded, perms, phi] = await Promise.all([loadThread(workspace, shortId, canManageInitiatives), getPerms(), loadPhiPanel(workspace, user, shortId)]);
  // A role without "See ARR" gets stand-ins (lib/arr-mask).
  const arrHidden = !can(perms, "arr.view");
  const seen = loaded && !can(perms, "recordings.view") ? { ...loaded, replay: null } : loaded;
  const data = seen && arrHidden
    ? maskArrDeep({ ...seen, score: seen.score?.usesRevenue ? null : seen.score })
    : seen;
  if (perf) {
    const now = performance.now();
    console.log(
      `[perf] thread ${shortId} session=${(sessionAt - perf).toFixed(0)}ms load=${(now - sessionAt).toFixed(0)}ms total=${(now - perf).toFixed(0)}ms`,
    );
  }
  if (!data) notFound();
  const canWrite = may(user, "requests.edit");
  const isAdmin = may(user, "settings.manage");
  // AI drafting set up (Cloud) but not in this plan: the drafts show locked
  // with the upgrade notice. Self-host has no plan to sell, so nothing shows.
  // Reply and ticket drafts each gate on their own setup.
  const aiOff = !hasFeature(workspace, "ai");
  const upgrade = <UpgradeNotice feature="ai" isAdmin={isAdmin} />;
  return (
    <ThreadView
      data={isDemo(workspace) ? { ...data, aiTicketAvailable: true, phi } : { ...data, phi }}
      demo={isDemo(workspace)}
      canWrite={canWrite}
      isAdmin={isAdmin}
      aiUpgrade={replyConfigured() && aiOff ? upgrade : null}
      ticketAiUpgrade={ticketSuggestionConfigured() && aiOff ? upgrade : null}
    />
  );
}
