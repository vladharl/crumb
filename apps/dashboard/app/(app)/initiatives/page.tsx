import { may } from "@/lib/permissions";
import { Suspense } from "react";
import { PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { NewInitiativeForm } from "./NewInitiativeForm";
import { InitiativesBoardTile } from "./InitiativesBoardTile";
import { InitiativesBoardSkeleton } from "./InitiativesBoardSkeleton";
import { Reveal } from "@/components/Reveal";

export const dynamic = "force-dynamic";
export const metadata = { title: "Roadmap" };

export default async function InitiativesListPage() {
  // Session check is fast (cookie + sessions table) and gates the
  // "+ New initiative" button visibility. The heavy query stays inside
  // the suspended board tile.
  const { user } = await getActiveSession();
  const canManage = may(user, "roadmap.edit");

  return (
    <>
      <PageHead
                title="Roadmap"
        actions={canManage ? <NewInitiativeForm /> : null}
      />
      <Suspense fallback={<InitiativesBoardSkeleton />}>
        <Reveal><InitiativesBoardTile /></Reveal>
      </Suspense>
    </>
  );
}
