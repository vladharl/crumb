import { Suspense } from "react";
import { PageHead, SkeletonPill } from "@crumb/ui";
import { InboxTableTile } from "./InboxTableTile";
import { InboxTableSkeleton } from "./InboxTableSkeleton";
import { ComposeActionsTile } from "./ComposeActionsTile";
import { Reveal } from "@/components/Reveal";
import { NeedsStrip } from "@/components/NeedsYou";

export const dynamic = "force-dynamic";
export const metadata = { title: "Inbox" };

export default function InboxPage() {
  return (
    <>
      <PageHead
        crumb="Daily"
        title="Inbox"
        actions={
          <Suspense fallback={<SkeletonPill width={92} />}>
            <Reveal><ComposeActionsTile /></Reveal>
          </Suspense>
        }
      />
      <NeedsStrip section="inbox" />
      <Suspense fallback={<InboxTableSkeleton />}>
        <Reveal><InboxTableTile /></Reveal>
      </Suspense>
    </>
  );
}
