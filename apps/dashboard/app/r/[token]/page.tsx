import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { listPublicRoadmap } from "@/lib/roadmap";
import { viewByToken } from "@/lib/roadmap-views";
import { PublicShell } from "../../[slug]/PublicShell";
import { RoadmapBody } from "../../[slug]/roadmap/RoadmapBody";
import { ViewPick } from "../../[slug]/roadmap/ViewPick";
import { requestLocale } from "@/lib/i18n/server";
import { publicStrings } from "@/lib/i18n/public";

// A roadmap for one audience (a customer, a partner, the board), reached by a
// private link. The token is the only key: no session, and the public pages
// need not be on. Revoking the link makes this 404 at once.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "Roadmap" },
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function PrivateRoadmapPage(
  props: { params: Promise<{ token: string }>; searchParams: Promise<{ view?: string }> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const link = await viewByToken(params.token);
  if (!link) notFound();
  const entries = await listPublicRoadmap(link.ws.id, {
    includeUnpublished: link.includeUnpublished,
    askedByAccountId: link.accountId,
  });
  const view = searchParams.view === "timeline" ? "timeline" : "board";
  const locale = await requestLocale(link.ws.locale);
  const t = publicStrings(locale);
  return (
    <PublicShell ws={link.ws} locale={locale} page="roadmap" title={t.roadmapTitle} lede={t.sharedWith(link.name)} width={1120} privateLink>
      <div className="row"><ViewPick value={view} label={t.roadmapView} views={t.views} /></div>
      <RoadmapBody entries={entries} view={view} followSlug={null} locale={locale} />
    </PublicShell>
  );
}
