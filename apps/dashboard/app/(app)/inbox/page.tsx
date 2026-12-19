import { Suspense } from "react";
import { PageHead, SkeletonPill } from "@crumb/ui";
import { InboxTableTile } from "./InboxTableTile";
import { InboxTableSkeleton } from "./InboxTableSkeleton";
import { ComposeActionsTile } from "./ComposeActionsTile";
import { Reveal } from "@/components/Reveal";

export const dynamic = "force-dynamic";
export const metadata = { title: "Inbox" };

export default function InboxPage() {
  return (
    <>
      <PageHead
        crumb="Daily"
        title="Inbox"
        lede="Every loop customers have opened, starting with the ones waiting on you."
        actions={
          <Suspense fallback={<SkeletonPill width={92} />}>
            <Reveal><ComposeActionsTile /></Reveal>
          </Suspense>
        }
      />
      <Suspense fallback={<InboxTableSkeleton />}>
        <Reveal><InboxTableTile /></Reveal>
      </Suspense>
    </>
  );
}
