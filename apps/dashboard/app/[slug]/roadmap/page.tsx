import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { listPublicRoadmap } from "@/lib/roadmap";
import { PublicShell, loadPublicWorkspace, publicMetadata } from "../PublicShell";
import { RoadmapBody } from "./RoadmapBody";
import { ViewPick } from "./ViewPick";

// Fresh on every request: turning the pages off, or an initiative private,
// takes effect at once.
export const dynamic = "force-dynamic";



export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
  const ws = await loadPublicWorkspace(params.slug);
  return ws ? publicMetadata(ws, "roadmap", `What ${ws.name} is working on now, next and later, and what shipped recently.`) : {};
}

export default async function PublicRoadmapPage({ params, searchParams }: { params: { slug: string }; searchParams: { view?: string } }) {
  const ws = await loadPublicWorkspace(params.slug);
  if (!ws) notFound();
  const entries = await listPublicRoadmap(ws.id);
  const view = searchParams.view === "timeline" ? "timeline" : "board";

  return (
    <PublicShell
      ws={ws}
      page="roadmap"
      title="Roadmap"
      lede="Follow anything to get an email when it moves."
      width={1120}
    >
      <div className="row"><ViewPick value={view} /></div>
      <RoadmapBody entries={entries} view={view} followSlug={ws.slug} />
    </PublicShell>
  );
}
