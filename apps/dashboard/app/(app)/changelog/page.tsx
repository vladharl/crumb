import { Suspense } from "react";
import { PageHead, SkeletonPill } from "@crumb/ui";
import { ChangelogTile } from "./ChangelogTile";
import { Reveal } from "@/components/Reveal";

export const dynamic = "force-dynamic";
export const metadata = { title: "Changelog" };

export default function ChangelogPage() {
  return (
    <>
      <PageHead
        crumb="Changelog"
        title="Changelog"
      />
      <Suspense fallback={<SkeletonPill width={120} />}>
        <Reveal><ChangelogTile /></Reveal>
      </Suspense>
    </>
  );
}
