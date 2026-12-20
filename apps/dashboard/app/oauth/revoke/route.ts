import { revokeToken } from "@/lib/oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /oauth/revoke (RFC 7009): token=<access or refresh token>&client_id=…
// Always 200, so a caller can't probe which tokens exist.
export async function POST(req: Request) {
  const form = new URLSearchParams(await req.text());
  const t = form.get("token");
  const clientId = form.get("client_id");
  if (t && clientId) await revokeToken(clientId, t);
  return new Response(null, { status: 200 });
}
