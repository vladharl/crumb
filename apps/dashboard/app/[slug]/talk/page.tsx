import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { lineWorkspace } from "@/lib/line/engine";
import { lineLang } from "@/lib/line/strings";
import { TalkClient } from "./TalkClient";

// /<slug>/talk: the no-login chat with Crumb Line. One text box, big type, no
// account, no form. Share the link on a receipt, an invoice, a text or a
// printed sign. 404 while Crumb Line is off.
export const dynamic = "force-dynamic";

export async function generateMetadata(props: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const params = await props.params;
  const ws = await lineWorkspace(params.slug);
  return ws ? { title: { absolute: `Talk to ${ws.name}` }, robots: { index: false } } : {};
}

export default async function TalkPage(props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const ws = await lineWorkspace(params.slug);
  if (!ws) notFound();
  const lang = lineLang((await headers()).get("accept-language"));
  return <TalkClient slug={ws.slug} name={ws.name} lang={lang} />;
}
