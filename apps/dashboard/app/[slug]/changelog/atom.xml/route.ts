import { feedResponse } from "@/lib/changelog-feed";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  return feedResponse(req, params.slug, "atom");
}
