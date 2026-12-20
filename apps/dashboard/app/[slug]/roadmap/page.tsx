import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { listPublicRoadmap } from "@/lib/roadmap";
import { PublicShell, loadPublicWorkspace, publicMetadata } from "../PublicShell";
import { RoadmapBody } from "./RoadmapBody";
import { ViewPick } from "./ViewPick";
import { requestLocale } from "@/lib/i18n/server";
import { publicStrings } from "@/lib/i18n/public";

// Fresh on every request: turning the pages off, or an initiative private,
// takes effect at once.
export const dynamic = "force-dynamic";



export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
  const ws = await loadPublicWorkspace(params.slug);
  return ws ? publicMetadata(ws, "roadmap", publicStrings(requestLocale(ws.locale)).roadmapMeta(ws.name)) : {};
}

export default async function PublicRoadmapPage({ params, searchParams }: { params: { slug: string }; searchParams: { view?: string } }) {
  const ws = await loadPublicWorkspace(params.slug);
  if (!ws) notFound();
  const entries = await listPublicRoadmap(ws.id);
  const view = searchParams.view === "timeline" ? "timeline" : "board";
  const locale = requestLocale(ws.locale);
  const t = publicStrings(locale);

  return (
    <PublicShell
      ws={ws}
      locale={locale}
      page="roadmap"
      title={t.roadmapTitle}
      lede={t.roadmapLede}
      width={1120}
    >
      <div className="row"><ViewPick value={view} label={t.roadmapView} views={t.views} /></div>
      <RoadmapBody entries={entries} view={view} followSlug={ws.slug} locale={locale} />
    </PublicShell>
  );
}
