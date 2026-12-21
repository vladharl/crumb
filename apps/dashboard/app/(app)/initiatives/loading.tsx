import { PageHead, SkeletonPill } from "@crumb/ui";
import { InitiativesBoardSkeleton } from "./InitiativesBoard";

export default function Loading() {
  return (
    <>
      <PageHead
        crumb="Roadmap items"
        title="Roadmap items"
        // Word for word from initiatives/page.tsx, so the head doesn't reflow.
        actions={<SkeletonPill width={110} />}
      />
      <InitiativesBoardSkeleton />
    </>
  );
}
