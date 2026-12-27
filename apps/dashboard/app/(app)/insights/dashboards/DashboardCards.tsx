import { Suspense, type ReactNode } from "react";
import { SkeletonCard } from "@crumb/ui";
import { Reveal } from "@/components/Reveal";
import { CARDS, type CardKey } from "@/lib/dashboards";
import type { Ctx } from "@/lib/insights/data";
import { Tiles } from "@/components/skeletons/kit";
import * as C from "../cards";
import s from "../insights.module.css";

function Slot({ children, title, kpis }: { children: ReactNode; title?: string; kpis: boolean }) {
  return <Suspense fallback={kpis ? <Tiles n={5} h={140} /> : <SkeletonCard title={title} lines={14} />}><Reveal>{children}</Reveal></Suspense>;
}

function card(key: CardKey, p: { ctx: Ctx; canManage: boolean }, targetHours: number, seg: string): ReactNode {
  switch (key) {
    case "kpis": return <C.KpiGrid {...p} targetHours={targetHours} aiEntitled={false} />;
    case "funnel": return <C.FunnelCard {...p} />;
    case "top": return <C.BuildCard {...p} />;
    case "untold": return <C.UntoldCard {...p} />;
    case "trend": return <C.TrendCard {...p} />;
    case "aging": return <C.AgingCard {...p} />;
    case "oldest": return <C.OldestCard {...p} />;
    case "spread": return <C.SpreadCard {...p} />;
    case "status": return <C.StatusCard {...p} />;
    case "team": return <C.TeamCard {...p} />;
    case "segment": return <C.SegmentCard {...p} seg={seg} fields={[]} />;
    case "statusArr": return <C.StatusArrCard {...p} />;
    case "tier": return <C.TierCard {...p} />;
    case "topAccounts": return <C.TopAccountsCard {...p} />;
    case "shippedMonth": return <C.ShippedMonthCard {...p} />;
    case "shippedList": return <C.ShippedListCard {...p} />;
    case "themes": return <C.ThemesCard {...p} />;
    case "movers": return <C.MoversCard {...p} />;
    case "mix": return <C.MixCard {...p} />;
    case "heatmap": return <C.HeatmapCard {...p} />;
  }
}

/** A dashboard's cards in its order: wide cards take a full row, the rest pair up. */
export function DashboardCards({ cards, ctx, canManage, targetHours, seg = "queue" }: { cards: CardKey[]; ctx: Ctx; canManage: boolean; targetHours: number; seg?: string }) {
  const p = { ctx, canManage };
  return (
    <div className={s.dashGrid}>
      {cards.map(k => {
        const meta = CARDS.find(c => c.key === k)!;
        return <div key={k} className={meta.wide ? s.dashWide : s.dashCell}><Slot title={meta.label} kpis={k === "kpis"}>{card(k, p, targetHours, seg)}</Slot></div>;
      })}
    </div>
  );
}
