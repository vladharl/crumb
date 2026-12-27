import { Suspense } from "react";
import Link from "next/link";
import { PageHead } from "@crumb/ui";
import { ChangelogTile } from "./ChangelogTile";
import { Reveal } from "@/components/Reveal";
import { ChangelogSkeleton } from "@/components/skeletons/RouteSkeleton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Changelog" };

export default async function ChangelogPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { entry } = await props.searchParams;
  const only = typeof entry === "string" && entry ? entry : undefined;
  return (
    <>
      <PageHead
        crumb={only ? <Link href="/changelog" style={{ color: "inherit" }}>Changelog</Link> : "Changelog"}
        title={only ? "Changelog entry" : "Changelog"}
      />
      <Suspense fallback={<ChangelogSkeleton />}>
        <Reveal><ChangelogTile only={only} /></Reveal>
      </Suspense>
    </>
  );
}
