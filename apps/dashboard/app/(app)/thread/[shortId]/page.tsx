import { Suspense } from "react";
import { and, eq } from "drizzle-orm";
import { db, items } from "@crumb/db";
import { getSession } from "@/lib/auth";
import { ThreadViewTile } from "./ThreadViewTile";
import { ThreadSkeleton } from "./ThreadSkeleton";
import { Reveal } from "@/components/Reveal";

export const dynamic = "force-dynamic";

// "FB-12 · Export to CSV": one lookup on the (workspace, short id) unique index.
// The short id is free text from the URL, so a failed lookup falls back to a
// plain title instead of throwing; the page decides what to render.
export async function generateMetadata(props: { params: Promise<{ shortId: string }> }) {
  const params = await props.params;
  const session = await getSession();
  if (!session) return {}; // the layout is about to redirect to /login
  const [item] = await db
    .select({ title: items.title })
    .from(items)
    .where(and(eq(items.workspaceId, session.workspace.id), eq(items.shortId, params.shortId)))
    .limit(1)
    .catch(() => []);
  return { title: item ? `${params.shortId} · ${item.title}` : "Not found" };
}

export default async function ThreadPage(props: { params: Promise<{ shortId: string }> }) {
  const params = await props.params;
  return (
    <Suspense fallback={<ThreadSkeleton shortId={params.shortId} />}>
      <Reveal><ThreadViewTile shortId={params.shortId} /></Reveal>
    </Suspense>
  );
}
