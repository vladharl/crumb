import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { loadPage, loadPicked, loadSetup } from "../load";
import { askKey } from "../view";

export const dynamic = "force-dynamic";

// The inbox of a big workspace asks here for each view, a page at a time
// (usePage.ts). Reads only, in the session's workspace.
export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const p = new URL(req.url).searchParams;
  const key = askKey(p, p.get("merged") === "1", p.get("saved") === "1");
  const setup = await loadSetup(session);
  const body = p.get("pick") === "1" ? await loadPicked(session, setup, key) : await loadPage(session, setup, key, Number(p.get("take")) || 0);
  return NextResponse.json(body, { headers: { "Cache-Control": "private, no-store" } });
}
