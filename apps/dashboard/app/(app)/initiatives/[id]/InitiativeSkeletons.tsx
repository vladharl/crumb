import Link from "next/link";
import {
  Card, CardHead, PageHead,
  SkeletonCircle, SkeletonKpiStrip, SkeletonLine, SkeletonPill, SkeletonRow,
} from "@crumb/ui";

const GRID = "64px 86px 1fr 140px 110px 90px 56px";

export function InitiativeHeaderSkeleton() {
  return (
    <>
      <PageHead
        crumb={<Link href="/initiatives" style={{ color: "inherit" }}>Roadmap items</Link>}
        title={<SkeletonLine className="skel-title" height={26} />}
        lede={<SkeletonLine className="skel-lede" width="90%" height={14} />}
        actions={<SkeletonPill width={68} />}
      />
      <Card>
        <div className="card-body row gap-5" style={{ alignItems: "center", flexWrap: "wrap" }}>
          <SkeletonCircle size={44} />
          <div className="col gap-2 grow" style={{ minWidth: 220 }}>
            <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
              <SkeletonLine width={48} height={10} />
              <SkeletonPill />
              <SkeletonPill width={100} />
            </div>
            <SkeletonLine width="35%" height={12} />
          </div>
          <SkeletonKpiStrip count={2} />
        </div>
      </Card>
    </>
  );
}

export function InitiativeFeedbackSkeleton() {
  return (
    <Card style={{ padding: 0 }}>
      <CardHead title={<SkeletonLine width={110} height={12} />} />
      {/* The columns are wider than a phone: clip them, or the whole page widens. */}
      <div className="list" style={{ overflow: "hidden" }}>
        {Array.from({ length: 6 }).map((_, i) => (
          <SkeletonRow
            key={i}
            gridTemplateColumns={GRID}
            columns={["line", "pill", "line", "line", "pill", "line", "line"]}
          />
        ))}
      </div>
    </Card>
  );
}
