import { may } from "@/lib/permissions";
import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { requireSession } from "@/lib/auth";
import { isCloud } from "@/lib/tier";
import { supportContactEnabled } from "@/lib/email";
import { isDemo } from "@/lib/demo";
import { hasFeature } from "@/lib/entitlements";
import { countNeedsReply, loadNeedsYou } from "@/lib/needs-you";
import { offNotices } from "@/lib/off-notice";
import { readPortal } from "@/lib/portal/config";
import { feedbackOn } from "@/lib/product-feedback";
import { AppShell } from "./AppShell";
import { THEME_BOOT } from "@/components/theme";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { workspace, user } = await requireSession();
  // What waits on this teammate: the sidebar counts and the page strips start
  // from it, and the shell keeps it fresh after that.
  const [needs, needsReply] = await Promise.all([
    loadNeedsYou(workspace, user).catch(() => []),
    countNeedsReply(workspace.id, user.id).catch(() => 0),
  ]);
  return (
    <>
      {/* Sets light or dark before the first paint, so dark never flashes light. */}
      <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      <AppShell
        user={{
          id: user.id,
          name: user.name,
          email: user.email,
          initials: user.initials,
          workspaceName: workspace.name,
        }}
        showAi={hasFeature(workspace, "ai_agents")}
        showAsk={isCloud()}
        // The sidebar's "Ideas portal" opens the live page once it's published.
        portalHref={readPortal(workspace.portal).enabled ? `/${workspace.slug}/ideas` : null}
        demo={isDemo(workspace)}
        tourDone={user.guideCompletedAt != null || isDemo(workspace)}
        supportEnabled={supportContactEnabled()}
        feedback={feedbackOn(workspace)}
        needs={needs}
        needsReply={needsReply}
        off={offNotices(workspace, may(user, "settings.manage"))}
        // The wide sidebar remembers being collapsed (a cookie, so the first
        // paint is already right).
        sideMini={(await cookies()).get("crumb_side")?.value === "mini"}
      >
        {children}
      </AppShell>
    </>
  );
}
