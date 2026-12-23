import { Card, PageHead, SkeletonPill } from "@crumb/ui";

// Its own, or the roadmap board's skeleton would show here first.
export default function Loading() {
  return (
    <>
      <PageHead title="Tell customers" actions={<SkeletonPill width={180} />} />
      <Card><div className="card-body" style={{ minHeight: 240 }} /></Card>
    </>
  );
}
