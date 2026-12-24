import { Suspense } from "react";
import { PageHead } from "@crumb/ui";
import { Reveal } from "@/components/Reveal";
import { NeedsList } from "@/components/NeedsYou";
import { NotificationsFeedTile, type FeedFilter } from "../notifications/NotificationsFeedTile";
import { NotificationsFeedSkeleton as FeedSkeleton } from "../notifications/NotificationsSkeletons";
import { ShowPicker } from "./ShowPicker";

export const dynamic = "force-dynamic";
export const metadata = { title: "Waiting on you" };

// Everything that waits on you, each with the one button that does it. The
// shell already holds the list (components/NeedsYou.tsx), so this page only
// lays it out. "All activity" is the feed that used to sit under the bell.
export default async function NeedsYouPage(props: { searchParams: Promise<{ show?: string; filter?: string }> }) {
  const searchParams = await props.searchParams;
  const show = searchParams.show === "activity" ? "activity" : "needs";
  const filter: FeedFilter = searchParams.filter === "unread" || searchParams.filter === "mentions" ? searchParams.filter : "all";
  return (
    <>
      <PageHead title="Waiting on you" actions={<ShowPicker show={show} />} />
      {show === "needs" ? (
        <NeedsList />
      ) : (
        <Suspense fallback={<FeedSkeleton />}>
          <Reveal><NotificationsFeedTile filter={filter} /></Reveal>
        </Suspense>
      )}
    </>
  );
}
