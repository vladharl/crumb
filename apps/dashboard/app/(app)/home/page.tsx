import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { Card, CardHead, PageHead, SkeletonCard } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { getPerms } from "@/lib/permissions-server";
import { can } from "@/lib/permissions";
import { isDemo } from "@/lib/demo";
import { hasFeature } from "@/lib/entitlements";
import { parseScope } from "@/lib/insights/scope";
import type { Ctx } from "@/lib/insights/data";
import { cardsFor, homeCard, HOME_CARDS, wideFor, type HomeCardId } from "@/lib/home-cards";
import { Reveal } from "@/components/Reveal";
import { NeedsList } from "@/components/NeedsYou";
import { SetupChecklist } from "@/components/SetupChecklist";
import * as C from "../insights/cards";
import { ReleaseCard, RiskCard } from "./cards";
import { EditCards } from "./EditCards";
import { HomeGrid } from "./HomeGrid";
import s from "./home.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Home" };

function Slot({ children, title }: { children: ReactNode; title: string }) {
  return <Suspense fallback={<SkeletonCard title={title} lines={4} />}><Reveal>{children}</Reveal></Suspense>;
}

// Home: the same question cards for the whole team (an admin picks them), plus
// one card each person can pin for themselves. Each card links to the page
// that answers its question in full.
export default async function HomePage() {
  const { workspace, user } = await getActiveSession();
  const perms = await getPerms();
  const hideArr = !can(perms, "arr.view");
  const scope = parseScope({});
  if (hideArr) scope.rank = "accounts";
  const ctx: Ctx = { ws: workspace.id, s: scope, me: user.id, now: new Date(), hideArr };
  const canManage = user.role === "admin" || user.role === "pm";
  const { cards, pinned } = cardsFor(workspace.homeCards, user.homePin, user.homeOrder);
  const readOnly = isDemo(workspace);
  const wide = wideFor(workspace.homeWide, user.homeWide);

  const title = (id: HomeCardId) => {
    const c = homeCard(id);
    return <Link href={c.href} className={s.q}>{c.question}{id === pinned && <span className={s.pin}>Pinned by you</span>}</Link>;
  };
  const p = (id: HomeCardId) => ({ ctx, canManage, q: title(id) });
  const card = (id: HomeCardId): ReactNode => {
    switch (id) {
      case "needs": return (
        <Card>
          <CardHead title={title(id)} />
          <div className="card-body"><NeedsList limit={2} /></div>
        </Card>
      );
      case "build": return <C.TopRequestsCard {...p(id)} />;
      case "untold": return <C.UntoldCard {...p(id)} empty="Every customer whose request shipped has heard back." />;
      case "release": return <ReleaseCard ws={workspace.id} q={title(id)} hideArr={hideArr} />;
      case "risk": return <RiskCard ws={workspace.id} q={title(id)} hideArr={hideArr} ai={hasFeature(workspace, "ai")} />;
      case "changed": return <C.WhatChanged {...p(id)} empty="Nothing moved much against the period before." />;
      case "loop": return <C.FunnelCard {...p(id)} />;
      case "trend": return <C.TrendCard {...p(id)} />;
      case "areas": return <C.ThemesCard {...p(id)} />;
      case "quiet": return <C.QuietCard {...p(id)} empty="Every paying customer sent feedback in the last 60 days." />;
    }
  };

  return (
    <div className={s.page}>
      <PageHead
        title="Home"
        actions={readOnly ? undefined : (
          <EditCards
            isAdmin={user.role === "admin"}
            all={HOME_CARDS.map(c => ({ id: c.id, question: c.question }))}
            cards={cards}
            wide={cards.filter(id => wide.has(id))}
            pin={pinned}
          />
        )}
      />
      {user.role === "admin" && !workspace.setupSkippedAt && <SetupChecklist workspace={workspace} isAdmin hideWhenDone skippable={!readOnly} />}
      <HomeGrid
        readOnly={readOnly}
        cards={cards.map(id => ({
          id,
          wide: wide.has(id),
          label: homeCard(id).question,
          node: <Slot title={homeCard(id).question}>{card(id)}</Slot>,
        }))}
      />
    </div>
  );
}
