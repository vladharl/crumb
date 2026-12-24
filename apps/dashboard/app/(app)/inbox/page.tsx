import { Suspense } from "react";
import { PageHead, SkeletonPill } from "@crumb/ui";
import { InboxTableTile } from "./InboxTableTile";
import { InboxTableSkeleton } from "./InboxTableSkeleton";
import { ComposeActionsTile } from "./ComposeActionsTile";
import { Reveal } from "@/components/Reveal";

export const dynamic = "force-dynamic";
export const metadata = { title: "Inbox" };

export default async function InboxPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const search = new URLSearchParams(Object.entries(await searchParams).flatMap(([k, v]) => (v === undefined ? [] : [[k, Array.isArray(v) ? v[0]! : v]])));
  return (
    <>
      <PageHead
        title="Inbox"
        actions={
          <Suspense fallback={<SkeletonPill width={92} />}>
            <Reveal><ComposeActionsTile /></Reveal>
          </Suspense>
        }
      />
      <Suspense fallback={<InboxTableSkeleton />}>
        <Reveal><InboxTableTile search={search} /></Reveal>
      </Suspense>
    </>
  );
}
