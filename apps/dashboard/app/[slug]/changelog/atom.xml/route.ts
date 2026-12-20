import { feedResponse } from "@/lib/changelog-feed";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request, { params }: { params: { slug: string } }) {
  return feedResponse(req, params.slug, "atom");
}
