"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Btn, Card, CardHead, Ic, PageHead, SkeletonBlock, SkeletonCard, SkeletonLine, SkeletonPill } from "@crumb/ui";
import { AccountFeedbackSkeleton, AccountHeroSkeleton, AccountSidebarSkeleton } from "@/app/(app)/accounts/[id]/AccountSkeletons";
import { AccountsTableSkeleton } from "@/app/(app)/accounts/AccountsTableSkeleton";
import { InboxTableSkeleton } from "@/app/(app)/inbox/InboxTableSkeleton";
import { InitiativeFeedbackSkeleton, InitiativeHeaderSkeleton } from "@/app/(app)/initiatives/[id]/InitiativeSkeletons";
import { InitiativesBoardSkeleton } from "@/app/(app)/initiatives/InitiativesBoardSkeleton";
import { ThreadSkeleton } from "@/app/(app)/thread/[shortId]/ThreadSkeleton";
import { NotificationsSidebarSkeleton } from "@/app/(app)/notifications/NotificationsSkeletons";
import SettingsLayout from "@/app/(app)/settings/layout";
import { Bar, Cards, FormCard, Half, ListCard, Rows, TableCard, Tight, Tiles } from "./kit";

/*
 * One skeleton per page. Every loading.tsx in the app renders this, and it draws
 * the page being opened, by its address: that page's own title, then its shape.
 * A loading.tsx above a page shows first and one nearer to the page can show
 * next. They draw the same thing, so a person sees one skeleton, never a general
 * one and then the page's. A new page adds its line here (route-skeleton.test.ts
 * checks that each page has one).
 */

const crumbLink = (href: string, label: string) => <Link href={href}>{label}</Link>;
const btn = <SkeletonBlock width={92} height={32} style={{ borderRadius: 8 }} />;
const pick = <SkeletonBlock width={120} height={32} style={{ borderRadius: 8 }} />;

type Draw = (q: URLSearchParams, path: string) => ReactNode;

const REPORT: Record<string, { title: string; body: ReactNode }> = {
  overview: { title: "Overview", body: <>
    <Tiles n={6} h={114} />
    <SkeletonCard lines={2} />
    <Half><SkeletonCard title="From request to told" lines={8} /><SkeletonCard title="What should we build?" lines={8} /></Half>
  </> },
  revenue: { title: "What customers want", body: <>
    <Half><SkeletonCard title="ARR by status" /><SkeletonCard title="Requests by customer size" /></Half>
    <SkeletonCard title="What should we build?" lines={8} />
    <SkeletonCard title="Top customers" lines={6} />
  </> },
  loop: { title: "How fast we answer", body: <>
    <Tiles n={6} h={114} />
    <Half><SkeletonCard title="From request to told" lines={8} /><SkeletonCard title="Reply target and decisions" lines={8} /></Half>
  </> },
  themes: { title: "Areas over time", body: <>
    <SkeletonCard title="Requests over time" lines={6} />
    <Half><SkeletonCard title="Busiest areas" lines={8} /><SkeletonCard title="Biggest changes" lines={8} /></Half>
  </> },
};

// Pages outside Settings, head included. First match wins.
const PAGES: Array<[RegExp, Draw]> = [
  [/^\/home$/, () => <Tight>
    <PageHead title="Home" />
    <Card><CardHead title={<SkeletonLine width={130} height={14} />} /><div className="card-body"><Cards n={3} h={62} max={980} /></div></Card>
    <SkeletonCard lines={8} />
  </Tight>],
  [/^\/needs-you$/, () => <><PageHead title="Waiting on you" actions={pick} /><Cards n={8} h={64} max={980} /></>],
  [/^\/inbox$/, () => <><PageHead title="Inbox" actions={<SkeletonPill width={92} />} /><InboxTableSkeleton /></>],
  [/^\/thread(\/|$)/, (_, path) => <ThreadSkeleton shortId={path.split("/")[2]} />],
  [/^\/items\/delete$/, () => <><PageHead title={<SkeletonLine width={220} height={26} />} /><ListCard title n={3} /></>],

  [/^\/initiatives\/tell$/, () => <><PageHead title="Tell customers" actions={<SkeletonBlock width={170} height={34} style={{ borderRadius: 8 }} />} />
    <ListCard title="Not told yet" n={3} end={[72]} /><ListCard title="Told" n={6} end={[44]} /></>],
  [/^\/(initiatives|roadmap)$/, () => <><PageHead title="Roadmap" actions={<SkeletonPill width={110} />} /><InitiativesBoardSkeleton /></>],
  [/^\/initiatives\//, () => <><InitiativeHeaderSkeleton /><InitiativeFeedbackSkeleton /></>],
  [/^\/areas\/edit$/, () => <><PageHead crumb="Areas" title="Edit map" actions={btn} /><Card><Rows n={14} h={41} lines={1} end={[24]} /></Card></>],
  [/^\/areas$/, () => <><PageHead crumb="Roadmap" title="Areas" actions={btn} /><Bar left={[62, 108, 84]} /><MapShape /></>],
  [/^\/changelog$/, () => <><PageHead crumb="Changelog" title="Changelog" /><ChangelogSkeleton /></>],

  [/^\/accounts\/import$/, () => <><PageHead crumb="Customers" title="Import customer data" actions={btn} />
    <FormCard title="From a file" parts={["text", "area", "area", "button"]} /><FormCard title="From a script" parts={["text", "code"]} /></>],
  [/^\/accounts$/, () => <><PageHead title="Customers" actions={<>
    <Btn icon={<Ic.doc style={{ width: 12, height: 12 }} />}>Export</Btn>
    <Btn variant="primary" icon={<Ic.plus style={{ width: 12, height: 12 }} />}>Add customer</Btn>
  </>} /><AccountsTableSkeleton /></>],
  [/^\/accounts\//, () => <><AccountHeroSkeleton /><div className="cols-2-1"><AccountFeedbackSkeleton /><AccountSidebarSkeleton /></div></>],
  [/^\/notices\/settings$/, () => <Tight><PageHead crumb={crumbLink("/notices", "Message many customers")} title="Set up" /><FormCard parts={["field", "field", "button"]} /></Tight>],
  [/^\/notices$/, () => <Tight><PageHead crumb={crumbLink("/initiatives/tell", "Tell customers")} title="Message many customers" /><Bar left={[104]} /><ListCard n={2} h={110} lines={3} end={["pill"]} /></Tight>],

  [/^\/insights$/, q => {
    const r = REPORT[q.get("v") ?? "overview"] ?? REPORT.overview!;
    return <Tight><PageHead crumb="Reports" title={r.title} /><Bar left={[112]} right={[124, 70, 34]} />{r.body}</Tight>;
  }],
  [/^\/insights\/requests$/, () => <Tight><PageHead crumb="Reports" title={<SkeletonLine width={260} height={26} />} /><Bar left={[210]} h={20} /><ListCard n={10} h={64} lead={52} end={["pill"]} /></Tight>],
  [/^\/insights\/decisions$/, () => <Tight><PageHead crumb="Reports" title="Decisions" /><Bar left={[116, 98, 150]} /><ListCard n={10} h={64} lead={52} end={["pill"]} /></Tight>],
  [/^\/insights\/portfolio$/, () => <Tight><PageHead crumb="Reports" title="Compare products" /><Bar left={[98]} right={[90]} /><TableCard cols={8} n={3} h={46} /></Tight>],
  [/^\/insights\/dashboards$/, () => <Tight><PageHead crumb="Reports" title="Dashboards" /><Bar left={[118]} /><ListCard n={3} h={47} lines={1} end={["pill", 120]} /></Tight>],
  [/^\/insights\/dashboards\//, () => <Tight><PageHead crumb={crumbLink("/insights/dashboards", "Dashboards")} title={<SkeletonLine width={320} height={30} />} />
    <Bar left={[300]} right={[52, 60]} /><Tiles n={5} h={140} /><Half><SkeletonCard lines={14} /><SkeletonCard lines={14} /></Half></Tight>],

  [/^\/signals$/, () => <Tight><PageHead crumb="Reports" title="All feedback" /><Bar left={[112]} right={[220, 110]} /><Tiles n={4} h={152} /><ListCard n={8} h={110} lines={3} /></Tight>],
  [/^\/signals\/releases$/, () => <Tight><PageHead crumb="Reports" title="App releases and reviews" /><Bar left={[112]} right={[220, 110]} />
    <Card><CardHead title={<SkeletonLine width={200} height={14} />} after={<SkeletonPill width={74} />} /><div style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}><Rows n={12} h={32} lines={1} end={[28]} /><Rows n={12} h={32} lines={1} end={[28]} /></div></Card>
    <TableCard title="Topics" cols={4} n={6} /></Tight>],
  [/^\/signals\/impact$/, () => <Tight><PageHead crumb="Reports" title="Churn and wins" lede={<SkeletonLine width="70%" height={14} style={{ margin: "4px 0" }} />} actions={<>{pick}{pick}</>} /><TableCard title={true} cols={7} n={7} h={37} /><FormCard title="Upload outcomes" parts={["text", "field"]} /></Tight>],
  [/^\/signals\/topics$/, () => <Tight><PageHead crumb={crumbLink("/signals", "All feedback")} title="Topics" actions={<Bar left={[76, 72, 84]} />} /><Bar left={[112]} right={[220, 110]} /><TableCard cols={5} n={16} h={40} indent={i => i % 3 !== 0} /></Tight>],
  [/^\/signals\/topics\/history$/, () => <Tight><PageHead crumb={crumbLink("/signals/topics", "Topics")} title="Topic changes" /><ListCard n={8} h={44} lines={1} lead={28} end={[60]} /></Tight>],
  [/^\/signals\/topics\/review$/, () => <Tight><PageHead crumb={crumbLink("/signals/topics/accuracy", "Accuracy")} title="Check topics" lede={<SkeletonLine width="80%" height={14} style={{ margin: "4px 0" }} />} /><ListCard n={6} h={122} lines={3} end={[70]} /></Tight>],
  [/^\/signals\/topics\/accuracy$/, () => <Tight><PageHead crumb={crumbLink("/signals/topics", "Topics")} title="Topic accuracy" lede={<SkeletonLine width="44%" height={14} style={{ margin: "4px 0" }} />} /><Tiles n={3} h={130} /><TableCard title="By topic" cols={6} n={12} h={42} /></Tight>],
  [/^\/signals\/topics\/accuracy\//, () => <Tight><PageHead crumb={crumbLink("/signals/topics/accuracy", "Accuracy")} title={<SkeletonLine width={280} height={30} />} lede={<SkeletonLine width="70%" height={14} style={{ margin: "4px 0" }} />} /><Tiles n={2} /><TableCard title="By topic" cols={7} n={10} /></Tight>],
  [/^\/signals\/topics\//, () => <Tight><PageHead crumb={crumbLink("/signals/topics", "Topics")} title={<SkeletonLine width={260} height={30} />} /><Bar left={[112]} right={[220, 110]} /><Tiles n={3} h={114} />
    <Card><CardHead title="By week" /><div className="card-body"><SkeletonBlock height={90} /></div></Card>
    <ListCard title="Feedback" n={5} h={110} lines={3} /></Tight>],
  [/^\/ask$/, () => <><PageHead crumb="Ask" title="Ask your feedback" /><FormCard parts={["row", "text", "text"]} /></>],

  [/^\/automation$/, () => <><PageHead title="Who gets what" /><Card><div style={{ display: "grid", gridTemplateColumns: "1fr 90px 1fr", gap: 72, alignItems: "center", padding: "18px 18px 44px" }}>
    {[5, 1, 7].map((n, c) => <div key={c} className="col" style={{ gap: 6 }}>{Array.from({ length: n }, (_, i) => <SkeletonBlock key={i} height={c === 1 ? 52 : 34} style={{ borderRadius: 10 }} />)}</div>)}
  </div></Card><Cards n={6} h={62} gap={8} /></>],
  [/^\/automation\/reply-times$/, () => <><PageHead title="Reply times" /><Card><Rows n={6} h={56} lines={1} end={[110, 160]} /></Card></>],
  [/^\/automation\/auto-fix$/, () => <><PageHead title="Auto-fix" /><FormCard title="Suggestions" after={32} parts={["switch", "switch", "switch", "switch", "text"]} /></>],
  [/^\/automation\/alerts$/, () => <><PageHead title="Alerts" /><ListCard title="Alerts" n={2} h={92} lines={3} end={[110]} /><TableCard title="Sent" cols={6} n={3} h={38} /></>],
  [/^\/automation\/log$/, () => <><PageHead title="What Crumb did" actions={pick} /><ListCard n={8} h={61} lead={64} /></>],
  [/^\/automation\/rules\//, () => <><PageHead crumb={crumbLink("/automation", "Who gets what")} title={<SkeletonLine width={180} height={30} />} /><FormCard parts={["row", "row", "button"]} /></>],
];

// Settings pages: the body only, their layout holds the title.
const SETTINGS: Record<string, ReactNode> = {
  "": <><FormCard title="Email delivery" after={32} parts={["text"]} /><FormCard title="Customers from other tools" parts={["text", "button"]} /><FormCard title="Customer digests" after={32} parts={["text", "button", "text"]} /></>,
  team: <><Bar left={[380]} h={32} /><Bar left={[340, 100]} h={36} /><ListCard n={6} h={62} lead="face" end={[70]} /></>,
  install: <><FormCard title="Try it" parts={["text", "button"]} /><FormCard title="Install the widget" parts={["text", "code", "code", "text", "code"]} /></>,
  branding: <>
    <Card>
      <CardHead title="Look and feel" after={<SkeletonPill width={96} />} />
      <div className="card-body branding-grid" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.1fr)", gap: 28 }}>
        <div className="col gap-4">{Array.from({ length: 7 }, (_, i) => <div key={i} className="col gap-2"><SkeletonLine width={90} height={10} /><SkeletonBlock height={36} /></div>)}</div>
        <SkeletonBlock height="100%" style={{ minHeight: 340 }} />
      </div>
    </Card>
    <FormCard title="Customer language" parts={["text", "field"]} />
  </>,
  integrations: <div className="int-tiles">{["mint", "peach", "butter"].map(t => (
    <div key={t} className={`int-tile tint-${t} col`} style={{ minHeight: 280, gap: 22 }}>{[70, 50, 62, 44, 56].map((w, i) => <SkeletonLine key={i} width={`${w}%`} />)}</div>
  ))}</div>,
  "api-keys": <><FormCard title="API keys" after={62} parts={["text", "row", "text"]} /><FormCard title="OAuth apps" parts={["row", "text", "text"]} /><FormCard title="REST API" parts={["row", "text"]} /><FormCard title="Connect over MCP" parts={["row", "text"]} /></>,
  webhooks: <><FormCard title="Outbound webhooks" after={84} parts={["text", "row", "area", "text"]} /><FormCard title="Payload & verification" parts={["text", "text", "code", "code", "code"]} /></>,
  notifications: <NotificationsSidebarSkeleton />,
  portal: <><FormCard title="Ideas portal" parts={["text", "text", "text", "field", "field", "field"]} /></>,
  privacy: <><FormCard title="AI" after={32} parts={["text", "switch", "switch", "switch"]} /><FormCard title="Redaction" after={40} parts={["text", "switch", "area", "text"]} /><FormCard title="Health information" after={32} parts={["text", "switch", "switch", "switch"]} /></>,
  fields: <><FormCard title="Request fields" after={32} parts={["row", "row", "row"]} /><FormCard title="Customer fields" after={32} parts={["row", "row", "row"]} /><FormCard title="Reasons" parts={["switch"]} /></>,
  scoring: <><FormCard title="Scoring" after={44} parts={["text", "button", "row", "text"]} /><ListCard title="Top open requests" n={5} h={42} lead={12} end={[32]} /></>,
  "product-lines": <ListCard title="Products" n={3} h={58} />,
  signals: <ListCard title="App stores and public posts" n={4} h={62} end={["pill"]} />,
  line: <><FormCard title="Chat assistant" parts={["text", "text", "text", "text"]} /><FormCard title="Where customers find it" parts={["code", "row", "row"]} /></>,
  billing: <FormCard title="Billing" after={72} parts={["text", "text", "text", "text", "text", "text", "text", "text"]} />,
  sso: <><FormCard title="Single sign-on" after={72} parts={["code", "field", "field", "area", "button"]} /><FormCard title="Domains" after={72} parts={["row"]} /></>,
  audit: <ListCard title="Activity log" n={10} h={60} lead={52} end={[24]} />,
  "security-log": <ListCard title="Security log" n={10} h={60} lead={52} end={[24]} />,
  "account-mapping": <FormCard title="Customer matching" after={80} parts={["text", "row", "row", "row", "row", "row", "row", "row", "row", "row", "row"]} />,
  "privacy/spot-check": <FormCard parts={["text", "area", "area", "button"]} />,
};

function settingsBody(path: string): ReactNode {
  const key = path.replace(/^\/settings\/?/, "");
  return SETTINGS[key] ?? (key.startsWith("privacy/spot-check/") ? SETTINGS["privacy/spot-check"] : undefined);
}

/** The skeleton of the page at `path`, or null when it has none. `inSettings`: the settings layout is already there. */
export function skeletonFor(path: string, q: URLSearchParams, inSettings = false): ReactNode {
  if (path === "/settings" || path.startsWith("/settings/")) {
    const body = settingsBody(path);
    if (!body) return null;
    return inSettings ? body : <SettingsLayout>{body}</SettingsLayout>;
  }
  return PAGES.find(([re]) => re.test(path))?.[1](q, path) ?? null;
}

export function RouteSkeleton({ inSettings }: { inSettings?: boolean }) {
  const path = usePathname();
  const q = useSearchParams();
  return skeletonFor(path, new URLSearchParams(q), inSettings)
    ?? <><PageHead title={<SkeletonLine width="32%" height={26} />} /><ListCard n={6} /></>;
}

/** The changelog's button, then its entries. Also what the page shows while the entries load. */
export function ChangelogSkeleton() {
  return <div className="col gap-4"><Bar left={[88]} /><SkeletonLine width={70} height={10} /><Cards n={4} h={132} /></div>;
}

// The tree of areas: the product on top, areas under it, sub-areas beside them.
function MapShape() {
  return (
    <div className="col" style={{ gap: 18 }}>
      <SkeletonBlock width={210} height={62} style={{ borderRadius: "var(--r-lg)" }} />
      {[4, 2, 2].map((n, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(0, 210px) minmax(0, 200px)", gap: "0 48px", alignItems: "center", marginLeft: 28 }}>
          <SkeletonBlock height={76} />
          <div className="col" style={{ gap: 10 }}>{Array.from({ length: n }, (_, j) => <SkeletonBlock key={j} height={70} />)}</div>
        </div>
      ))}
    </div>
  );
}
