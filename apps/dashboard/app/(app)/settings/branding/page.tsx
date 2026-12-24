import { may } from "@/lib/permissions";
import { headers } from "next/headers";
import { getActiveSession } from "@/lib/server";
import { originFromHeaders } from "@/lib/origin";
import { RESERVED_SLUGS } from "@/lib/provision";
import { BrandingCard } from "./BrandingCard";
import { PublicPagesCard } from "./PublicPagesCard";
import { RoadmapLinksCard } from "./RoadmapLinksCard";
import { LanguageCard } from "./LanguageCard";
import { cleanLocale } from "@/lib/i18n/locales";
import { DomainCard } from "./DomainCard";
import { checkDomain, recordsFor, type DomainCheck } from "@/lib/custom-domain";
import { readPortal } from "@/lib/portal/config";
import { asc, eq } from "drizzle-orm";
import { db, accounts } from "@crumb/db";
import { listViews } from "@/lib/roadmap-views";
import { formatDate } from "@/lib/timefmt";

export const dynamic = "force-dynamic";
export const metadata = { title: "Widget look and feel · Settings" };

export default async function BrandingPage() {
  const { workspace: ws, user } = await getActiveSession();
  const origin = originFromHeaders(await headers()) ?? "";
  const pages = ws.customDomain && ws.customDomainStatus === "active" ? `https://${ws.customDomain}` : `${origin}/${ws.slug}`;
  // A domain still waiting for DNS is checked again on each visit (at most
  // once a minute), so the card catches up without a button press.
  let check: DomainCheck | null = null;
  if (ws.customDomain && ws.customDomainStatus !== "active" && may(user, "settings.manage")
      && (!ws.customDomainCheckedAt || Date.now() - ws.customDomainCheckedAt.getTime() > 60_000)) {
    check = await checkDomain(ws);
  }
  const [links, accountRows] = await Promise.all([
    may(user, "settings.manage") ? listViews(ws.id) : Promise.resolve([]),
    may(user, "settings.manage")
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
      <LanguageCard initial={cleanLocale(ws.locale) ?? "en"} isAdmin={may(user, "settings.manage")} />
      <PublicPagesCard
        enabled={ws.publicPagesEnabled}
        isAdmin={may(user, "settings.manage")}
        // A slug from before the reserved list (lib/provision): the app's own
        // routes answer /<slug>/roadmap there, now or later, so no links.
        addressTaken={RESERVED_SLUGS.has(ws.slug)}
        roadmapUrl={`${pages}/roadmap`}
        changelogUrl={`${pages}/changelog`}
      />
      <DomainCard
        isAdmin={may(user, "settings.manage")}
        domain={ws.customDomain}
        status={check?.status ?? (ws.customDomainStatus === "active" ? "active" : ws.customDomain ? "pending" : null)}
        records={ws.customDomain && ws.customDomainToken ? recordsFor(ws.customDomain, ws.customDomainToken, check) : []}
        error={check ? check.error : ws.customDomainError}
        checkedAt={check ? "just now" : ws.customDomainCheckedAt ? formatDate(ws.customDomainCheckedAt) : null}
        pagesOn={ws.publicPagesEnabled || readPortal(ws.portal).enabled}
      />
      <RoadmapLinksCard
        isAdmin={may(user, "settings.manage")}
        accounts={accountRows}
        links={links.map(l => ({
          id: l.id, name: l.name, url: `${origin}/r/${l.token}`, accountName: l.accountName,
          includeUnpublished: l.includeUnpublished, lastViewed: l.lastViewedAt ? formatDate(l.lastViewedAt) : null,
        }))}
      />
    </>
  );
}
