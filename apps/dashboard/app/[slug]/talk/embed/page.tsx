import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { lineWorkspace } from "@/lib/line/engine";
import { lineLang } from "@/lib/line/strings";
import { TalkClient } from "../TalkClient";

// /<slug>/talk/embed: the same no-login chat, framed by talk.js on the
// vendor's own site. next.config.mjs lets any origin frame this path. The
// chat has no sign-in and nothing to approve, so a frame can't be used to
// act for a signed-in person.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false } };

export default async function TalkEmbedPage(props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const ws = await lineWorkspace(params.slug);
  if (!ws) notFound();
  const lang = lineLang((await headers()).get("accept-language"));
  return <TalkClient slug={ws.slug} name={ws.name} lang={lang} embed />;
}
