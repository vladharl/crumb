import { headers } from "next/headers";
import { getActiveSession } from "@/lib/server";
import { originFromHeaders } from "@/lib/origin";
import { RESERVED_SLUGS } from "@/lib/provision";
import { BrandingCard } from "./BrandingCard";
import { PublicPagesCard } from "./PublicPagesCard";
import { RoadmapLinksCard } from "./RoadmapLinksCard";
import { LanguageCard } from "./LanguageCard";
import { cleanLocale } from "@/lib/i18n/locales";
import { asc, eq } from "drizzle-orm";
import { db, accounts } from "@crumb/db";
import { listViews } from "@/lib/roadmap-views";
import { formatDate } from "@/lib/timefmt";

export const dynamic = "force-dynamic";
export const metadata = { title: "Widget look and feel · Settings" };

export default async function BrandingPage() {
  const { workspace: ws, user } = await getActiveSession();
  const origin = originFromHeaders(headers()) ?? "";
  const pages = `${origin}/${ws.slug}`;
  const [links, accountRows] = await Promise.all([
    user.role === "admin" ? listViews(ws.id) : Promise.resolve([]),
    user.role === "admin"
      ? db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.workspaceId, ws.id)).orderBy(asc(accounts.name)).limit(2000)
      : Promise.resolve([]),
  ]);
  return (
    <>
      <BrandingCard
        initialName={ws.name}
        initialAccent={ws.accent}
        initialLauncherBg={ws.launcherBg}
        initialEdge={(["right", "left"].includes(ws.launcherEdge) ? ws.launcherEdge : "right") as "right" | "left"}
        // A saved "always" behaves as "auto" in the widget: both read as Shown.
        initialVisibility={ws.launcherVisibility === "hidden" ? "hidden" : "auto"}
        initialOffsetY={ws.launcherOffsetY ?? 0}
        initialProductUrl={ws.productUrl}
      />
      <LanguageCard initial={cleanLocale(ws.locale) ?? "en"} isAdmin={user.role === "admin"} />
      <PublicPagesCard
        enabled={ws.publicPagesEnabled}
        isAdmin={user.role === "admin"}
        // A slug from before the reserved list (lib/provision): the app's own
        // routes answer /<slug>/roadmap there, now or later, so no links.
        addressTaken={RESERVED_SLUGS.has(ws.slug)}
        roadmapUrl={`${pages}/roadmap`}
        changelogUrl={`${pages}/changelog`}
      />
      <RoadmapLinksCard
        isAdmin={user.role === "admin"}
        accounts={accountRows}
        links={links.map(l => ({
          id: l.id, name: l.name, url: `${origin}/r/${l.token}`, accountName: l.accountName,
          includeUnpublished: l.includeUnpublished, lastViewed: l.lastViewedAt ? formatDate(l.lastViewedAt) : null,
        }))}
      />
    </>
  );
}
