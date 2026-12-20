import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { listPublicRoadmap } from "@/lib/roadmap";
import { viewByToken } from "@/lib/roadmap-views";
import { PublicShell } from "../../[slug]/PublicShell";
import { RoadmapBody } from "../../[slug]/roadmap/RoadmapBody";
import { ViewPick } from "../../[slug]/roadmap/ViewPick";

// A roadmap for one audience (a customer, a partner, the board), reached by a
// private link. The token is the only key: no session, and the public pages
// need not be on. Revoking the link makes this 404 at once.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "Roadmap" },
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function PrivateRoadmapPage({ params, searchParams }: { params: { token: string }; searchParams: { view?: string } }) {
  const link = await viewByToken(params.token);
  if (!link) notFound();
  const entries = await listPublicRoadmap(link.ws.id, {
    includeUnpublished: link.includeUnpublished,
    askedByAccountId: link.accountId,
  });
  const view = searchParams.view === "timeline" ? "timeline" : "board";
  return (
    <PublicShell ws={link.ws} page="roadmap" title="Roadmap" lede={`Shared with ${link.name}.`} width={1120} privateLink>
      <div className="row"><ViewPick value={view} /></div>
      <RoadmapBody entries={entries} view={view} followSlug={null} />
    </PublicShell>
  );
}
