"use client";

import { Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandMark, BrandName, Dropdown, Ic } from "@crumb/ui";
import { ConfirmProvider } from "@/components/confirm";
import { inert } from "@/components/Dialog";
import { ToastProvider } from "@/components/toast";
import { DraftOwner, dropDrafts } from "@/lib/drafts";
import { FreshPages } from "@/components/fresh";
import { DeleteItemsProvider } from "@/components/useDeleteItems";
import { TourProvider, TourLauncher, useTour } from "@/components/tour";
import { CommandProvider, CommandButton, type CommandGroup, type CommandItem } from "@/components/CommandPalette";
import { HelpProvider, HelpButton, useHelp } from "@/components/HelpPanel";
import { NeedsYouProvider, NeedsCount } from "@/components/NeedsYou";
import { ProductFeedback, openProductFeedback } from "@/components/ProductFeedback";
import { NavGlide } from "@/components/NavGlide";
import { RoomNav, type RoomPage } from "@/components/RoomNav";
import { SideFly } from "@/components/SideFly";
import type { NeedsItem } from "@/lib/needs-you";
import { SettingsSideList, settingsGroups } from "./settings/SettingsNav";
import { DemoContext } from "@/components/demo-context";
import type { OffNotice } from "@/lib/off-notice";
import { useTheme, THEME_LABELS, type ThemePref } from "@/components/theme";

type NavLink = {
  id: string;
  href: string;
  label: string;
  icon: (typeof Ic)[keyof typeof Ic];
  match?: (path: string) => boolean;
  /** The count beside this link. It is always the number its page opens with. */
  needs?: "inbox";
  /** Opens a public page in a new tab. */
  external?: boolean;
};
type NavGroup = { title: string; links: NavLink[] };

// The six rooms, the same for everyone. Each room's own pages (the Roadmap's
// board, areas, changelog...; every report) are picked inside the room
// (RoomNav), not listed in the sidebar.
const on = (href: string) => (p: string) => p === href || p.startsWith(`${href}/`);

// Telling customers lives in the Customers room (its address is older than the
// room). Notices message many customers at once: part of telling them.
const tellPage = (p: string) => on("/initiatives/tell")(p) || on("/notices")(p);

function roomPages(showAsk: boolean, portalHref: string | null, showAi: boolean): Record<string, RoomPage[]> {
  const v = (want: string | null) => (p: string, q: URLSearchParams) => p === "/insights" && (q.get("v") ?? null) === want;
  return {
    roadmap: [
      { href: "/initiatives", label: "Board", match: p => (on("/initiatives")(p) && !tellPage(p)) || p === "/roadmap" },
      { href: "/areas", label: "Areas", match: on("/areas") },
      { href: "/changelog", label: "Changelog", match: on("/changelog") },
      portalHref
        ? { href: portalHref, label: "Ideas portal", external: true }
        : { href: "/settings/portal", label: "Ideas portal" },
    ],
    customers: [
      { href: "/accounts", label: "All customers", match: on("/accounts") },
      { href: "/initiatives/tell", label: "Tell customers", match: tellPage },
    ],
    // Reports: plain questions first, then every other report.
    reports: [
      { href: "/insights", label: "Overview", match: v(null) },
      { href: "/insights?v=revenue", label: "What customers want", match: v("revenue") },
      { href: "/insights?v=loop", label: "How fast we answer", match: v("loop") },
      { href: "/signals/releases", label: "App releases and reviews", match: on("/signals/releases") },
      { href: "/signals/impact", label: "Churn and wins", match: on("/signals/impact") },
      { href: "/insights/decisions", label: "Decisions", match: on("/insights/decisions") },
      { href: "/insights?v=themes", label: "Areas over time", match: v("themes") },
      { href: "/signals", label: "All feedback", match: p => p === "/signals" },
      { href: "/signals/topics", label: "Topics", match: on("/signals/topics") },
      { href: "/insights/dashboards", label: "Dashboards", match: on("/insights/dashboards") },
      { href: "/insights/portfolio", label: "Compare products", match: on("/insights/portfolio") },
      ...(showAsk ? [{ href: "/ask", label: "Ask", match: (p: string) => p === "/ask" }] : []),
    ],
    // What Crumb does on its own.
    automation: [
      { href: "/automation", label: "Who gets what", match: p => p === "/automation" || on("/automation/rules")(p) },
      { href: "/automation/reply-times", label: "Reply times" },
      ...(showAi ? [{ href: "/automation/auto-fix", label: "Auto-fix" }] : []),
      { href: "/automation/alerts", label: "Alerts" },
      { href: "/automation/log", label: "What Crumb did" },
    ],
  };
}
/** How many of the Reports list are the plain questions (the rest go under "More reports"). */
const REPORT_QUESTIONS = 6;

function navGroups(): NavGroup[] {
  return [
    { title: "", links: [
      { id: "home", href: "/home", label: "Home", icon: Ic.home,
        match: p => p === "/home" || p === "/needs-you" },
      { id: "inbox", href: "/inbox", label: "Inbox", icon: Ic.inbox,
        match: p => p === "/inbox" || p.startsWith("/thread"), needs: "inbox" },
      { id: "roadmap", href: "/initiatives", label: "Roadmap", icon: Ic.map,
        match: p => (["/initiatives", "/areas", "/changelog"].some(h => on(h)(p)) && !tellPage(p)) || p === "/roadmap" },
      { id: "customers", href: "/accounts", label: "Customers", icon: Ic.users,
        match: p => on("/accounts")(p) || tellPage(p) },
      { id: "reports", href: "/insights", label: "Reports", icon: Ic.chart,
        match: p => on("/insights")(p) || on("/signals")(p) || p === "/ask" },
      { id: "automation", href: "/automation", label: "Automation", icon: Ic.flow, match: on("/automation") },
    ] },
  ];
}

// ⌘K actions. `perm` hides what this person can't do. /inbox, /initiatives and
// /settings/team open their form when they see the param.
const ACTIONS: CommandItem[] = [
  { label: "Compose feedback", href: "/inbox?compose=1", keywords: "new create log on behalf customer email call", perm: "requests.edit" },
  { label: "New roadmap item", href: "/initiatives?new=1", keywords: "create theme roadmap", perm: "roadmap.edit" },
  { label: "Invite a teammate", href: "/settings/team?invite=1", keywords: "member add user team", perm: "team.manage" },
  { label: "Message many customers", href: "/notices?new=1", keywords: "mass notify everyone shipped email braze marketing cloud announce", perm: "requests.edit" },
  { label: "New rule", href: "/automation/rules/new", keywords: "routing route assign team queue who gets what automation", perm: "rules.manage" },
  { label: "Install the widget", href: "/settings/install", keywords: "embed snippet script setup" },
];

// Settings sub-pages surfaced in the ⌘K palette (journey order, matching
// SettingsNav). Billing is Cloud-only, as there: the community build has no
// such route.
// Every settings page in the ⌘K palette, from the same list the Settings
// sidebar shows (SettingsNav), so old names and keywords find them too. A page
// that shares an entry (Webhooks under Integrations) gets its own row.
const SETTINGS_ITEMS: CommandItem[] = settingsGroups().flatMap(g => g.items.flatMap(n => [
  { label: `Settings → ${n.label}`, href: n.href, keywords: `${g.title} ${n.keywords ?? ""} ${(n.parts ?? []).map(p => p.label).join(" ")}` },
  ...(n.parts ?? []).slice(1).map(p => ({ label: `Settings → ${n.label} → ${p.label}`, href: p.href, keywords: `${g.title} ${n.keywords ?? ""}` })),
]));
// Words people still use for a room's pages (old names too).
const PAGE_KEYWORDS: Record<string, string> = {
  "/automation/reply-times": "queues teams sla target reminder routing workflow",
  "/automation/auto-fix": "github fix ai background reviewer suggestions",
  "/automation/alerts": "spike warning notify",
  "/automation/log": "history activity ai agent",
  "/areas": "product map",
  "/initiatives/tell": "notices notify shipped heard back untold mass message announce",
  "/insights/decisions": "decision log why we said no",
  "/signals": "signals reviews posts",
  "/signals/releases": "release compare",
  "/signals/impact": "impact",
};
const NEEDS_ITEM: CommandItem = { label: "Waiting on you", href: "/needs-you", keywords: "needs you notifications bell activity mentions replies todo" };

export type ShellUser = {
  id: string;
  name: string;
  email: string;
  initials: string;
  workspaceName: string;
};

// A quiet hello for anyone who opens devtools. Crumb is open source and
// self-hostable, so the curious developer poking around the console is exactly
// the person worth greeting — in the brand's own voice, tied to its thesis
// (follow-through), with no fabricated CTA. Once per load, client-only.
let consoleGreeted = false;
function greetTheConsole() {
  if (consoleGreeted || typeof window === "undefined") return;
  consoleGreeted = true;
  const ember = "color:#CF470D;font:600 14px/1.5 ui-sans-serif,system-ui";
  const ink = "color:#37443D;font:400 12px/1.6 ui-sans-serif,system-ui";
  console.log(
    "%cCrumb%c is open source: https://github.com/vladharl/crumb",
    ember, ink,
  );
}

// Tabs the phone bar shows; the rest wait under More.
const ANSWER_PAGES = ["/home", "/needs-you", "/inbox", "/thread", "/initiatives/tell", "/notices"];
const BAR_IDS = new Set(["home", "inbox", "roadmap", "customers"]);

export function AppShell({ user, showAsk = false, showAi = false, portalHref = null, tourDone = true, supportEnabled = false, demo = false, feedback = false, needs = [], needsReply = 0, off = [], sideMini = false, children }: { user: ShellUser; showAsk?: boolean; showAi?: boolean; portalHref?: string | null; tourDone?: boolean; supportEnabled?: boolean; demo?: boolean; feedback?: boolean; needs?: NeedsItem[]; needsReply?: number; off?: OffNotice[]; sideMini?: boolean; children: ReactNode }) {
  const pathname = usePathname();
  // On Home already, the logo has nowhere to go: it bounces instead.
  const [bounces, setBounces] = useState(0);
  const bounce = () => { if (pathname === "/home") setBounces(n => n + 1); };
  const [open, setOpen] = useState(false);
  // Wide screens: the sidebar folds to its icons. Settings always opens wide,
  // since its sections have no icons.
  const [mini, setMini] = useState(sideMini);
  const toggleMini = () => setMini(m => {
    document.cookie = `crumb_side=${m ? "full" : "mini"}; path=/; max-age=31536000; samesite=lax`;
    return !m;
  });
  const burgerRef = useRef<HTMLButtonElement>(null);
  const theme = useTheme();

  // Greet anyone who opens the console — once, on first mount.
  useEffect(() => { greetTheConsole(); }, []);

  // Close the More sheet when we grow back to the wide layout.
  useEffect(() => {
    const onResize = () => { if (window.innerWidth > 1024) setOpen(false); };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Close it on navigation.
  useEffect(() => { setOpen(false); }, [pathname]);
  // Where "Back to Crumb" in Settings goes: the last app page before Settings.
  const [backHref, setBackHref] = useState("/home");
  useEffect(() => { if (!pathname.startsWith("/settings")) setBackHref(pathname); }, [pathname]);

  const groups = navGroups();
  const rooms = roomPages(showAsk, portalHref, showAi);
  const tabs = groups.flatMap(g => g.links);
  const active = tabs.find(n => (n.match ?? (p => p === n.href))(pathname));
  const onSettings = pathname.startsWith("/settings");
  const label = active?.label ?? (onSettings ? "Settings" : "");
  // The More sheet: what the tab bar has no room for.
  const moreGroups = groups
    .map(g => ({ ...g, links: g.links.filter(n => !BAR_IDS.has(n.id)) }))
    .filter(g => g.links.length > 0);
  const moreActive = open || onSettings || moreGroups.some(g => g.links.some(n => (n.match ?? (p => p === n.href))(pathname)));
  // The current section's link says so (aria-current); globals.css styles
  // the active link on it.
  const current = (on: boolean) => ({ "aria-current": on ? ("page" as const) : undefined });

  const paletteGroups: CommandGroup[] = [
    { label: "Actions", items: ACTIONS },
    { label: "Go to", items: [
      ...tabs.filter(n => !n.external).map(n => ({ label: n.label, href: n.href })),
      ...Object.entries(rooms).flatMap(([room, pages]) => pages.filter(x => !x.external).slice(1).map(x => ({ label: x.label, href: x.href, keywords: `${room} ${PAGE_KEYWORDS[x.href] ?? ""}` }))),
      NEEDS_ITEM,
    ] },
    { label: "Settings", items: SETTINGS_ITEMS },
  ];

  return (
    <ConfirmProvider>
    <ToastProvider demo={demo}>
    <DraftOwner.Provider value={user.id}>
    <FreshPages>
    <DeleteItemsProvider>
    <TourProvider autoStart={!tourDone}>
    <CommandProvider groups={paletteGroups}>
    <HelpProvider supportEnabled={supportEnabled} userEmail={user.email}>
    <NeedsYouProvider initial={needs} initialReply={needsReply}>
    <div className="app" data-feedback={feedback || undefined} data-side={mini && !onSettings ? "mini" : undefined}>
      <SkipLink />

      {/* Wide screens: one sidebar. Settings opens into its sections. */}
      <aside className="side" aria-label="App">
        <div className="side-head">
          <Link href="/home" className="side-brand" onClick={bounce}>
            <BounceMark key={bounces} on={bounces > 0} />
            <span className="side-brand-text">
              <span className="topbar-name"><BrandName height={14} /></span>
              <span className="side-ws">{user.workspaceName}</span>
            </span>
          </Link>
          {!onSettings && (
            <button type="button" className="side-fold" onClick={toggleMini} aria-expanded={!mini} aria-label={mini ? "Expand sidebar" : "Collapse sidebar"} title={mini ? "Expand sidebar" : "Collapse sidebar"}>
              <Ic.chevR className="ic" />
            </button>
          )}
        </div>
        <CommandButton />
        {onSettings ? (
          // In Settings the sidebar lists its sections, with one way back.
          <nav className="side-nav" aria-label="Settings">
            <NavGlide watch={pathname} />
            <Link href={backHref} className="side-item side-back">
              <Ic.chevR className="ic flip" />
              <span>Back to Crumb</span>
            </Link>
            <SettingsSideList flat />
          </nav>
        ) : (
          <nav className="side-nav" aria-label="Sections">
            <NavGlide watch={`${pathname}|${mini}`} />
            {groups.map((g, gi) => (
              <div key={gi} className="side-group" role="group" aria-label={g.title || "Sections"}>
                {g.title && <span className="side-group-title" aria-hidden="true">{g.title}</span>}
                {g.links.map(n => (
                  <SideFly key={n.id} on={mini} label={n.label} pages={rooms[n.id]} questions={REPORT_QUESTIONS}>
                    <NavItem n={n} className="side-item" on={n === active} />
                  </SideFly>
                ))}
              </div>
            ))}
            <div className="side-rule" />
            <SideFly on={mini} label="Settings">
              <Link href="/settings" className="side-item" data-tour="settings">
                <Ic.settings className="ic" />
                <span>Settings</span>
                <NeedsCount of="settings" />
              </Link>
            </SideFly>
          </nav>
        )}
        <div className="side-foot">
          <UserMenu user={user} theme={theme} up />
          <HelpButton />
        </div>
      </aside>

      {/* Narrow screens: a slim top bar, and a tab bar at the bottom. */}
      <header className="topbar">
        <Link href="/home" className="topbar-brand" onClick={bounce}>
          <BounceMark key={bounces} on={bounces > 0} />
          <span className="topbar-name"><BrandName height={14} /></span>
          <span className="topbar-ws">{user.workspaceName}</span>
        </Link>
        <div className="topbar-right">
          <CommandButton />
          <HelpButton />
          <UserMenu user={user} theme={theme} />
        </div>
      </header>

      {/* The More sheet. Closed, it waits off-canvas: inert, so Tab and
          screen readers skip it. */}
      <div className={`scrim ${open ? "show" : ""}`} onClick={() => setOpen(false)} />
      <nav id="mobile-nav" className={`mobile-nav ${open ? "open" : ""}`} aria-label="More" {...inert(!open)}>
        {moreGroups.map((g, gi) => (
          <div key={gi} className="nav-group" role="group" aria-label={g.title || "Sections"}>
            {g.title && <span className="nav-group-title" aria-hidden="true">{g.title}</span>}
            {g.links.map(n => (
              <NavItem key={n.id} n={n} className="nav-item" on={(n.match ?? (p => p === n.href))(pathname)} onClick={() => setOpen(false)} tour={false} />
            ))}
          </div>
        ))}
        <div className="side-rule" />
        <Link href="/settings" className="nav-item" {...current(onSettings)} onClick={() => setOpen(false)}>
          <Ic.settings className="ic" />
          <span>Settings</span>
          <NeedsCount of="settings" />
        </Link>
        {/* Focus goes to the More tab first: Help returns focus to what had it
            when it opened, and this item is about to go inert. */}
        {feedback && (
          <button type="button" className="nav-item" onClick={() => { setOpen(false); burgerRef.current?.focus(); openProductFeedback(); }}>
            <Ic.send className="ic" />
            <span>Send feedback</span>
          </button>
        )}
        <MobileHelpButton onSelect={() => { setOpen(false); burgerRef.current?.focus(); }} />
        <div className="row between" style={{ padding: "8px 6px", marginTop: 8, borderTop: "var(--border)" }}>
          <TourLauncher />
          <a className="link-back" href="/logout">Sign out →</a>
        </div>
      </nav>

      {/* No ring: main is only focused as the skip link's landing (globals.css). */}
      <main id="main" className="content" data-screen-label={label}>
        {demo && (
          <div className="demo-banner" role="note">
            <span>You&apos;re looking around a read-only demo. Googol and its customers are made up.</span>
            <a href="/signup" className="btn sm">Start free</a>
          </div>
        )}
        {/* Where people answer customers, say what won't reach them. */}
        {ANSWER_PAGES.some(p => pathname === p || pathname.startsWith(`${p}/`)) && off.map(o => (
          <div key={o.key} className="off-bar" role="status">
            <span>{o.text}</span>
            {o.href && <Link href={o.href} className="btn sm">{o.action}</Link>}
          </div>
        ))}
        {active && rooms[active.id] && (
          <Suspense fallback={null}><RoomNav room={active.id} pages={rooms[active.id]} questions={REPORT_QUESTIONS} /></Suspense>
        )}
        <DemoContext.Provider value={demo}>{children}</DemoContext.Provider>
      </main>

      <nav className="tabbar" aria-label="Sections">
        <NavGlide inner=".tab-pill" watch={`${pathname}|${open}`} />
        {tabs.filter(n => BAR_IDS.has(n.id)).map(n => {
          const Icon = n.icon;
          return (
            <Link key={n.id} href={n.href} className="tab" data-tour={n.id === "home" ? "notifs" : n.id} {...current(n === active && !open)}>
              <span className="tab-pill"><Icon className="ic" />{n.needs && <NeedsCount of={n.needs} />}</span>
              <span>{n.label}</span>
            </Link>
          );
        })}
        <button
          ref={burgerRef}
          type="button"
          className="tab"
          data-tour="settings"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
          aria-controls="mobile-nav"
          aria-current={moreActive && !open ? "page" : undefined}
        >
          <span className="tab-pill"><Ic.more className="ic" /><NeedsCount of="settings" /></span>
          <span>More</span>
        </button>
      </nav>
      {feedback && <ProductFeedback />}
    </div>
    </NeedsYouProvider>
    </HelpProvider>
    </CommandProvider>
    </TourProvider>
    </DeleteItemsProvider>
    </FreshPages>
    </DraftOwner.Provider>
    </ToastProvider>
    </ConfirmProvider>
  );
}

// One destination: a link in the app, or a public page in a new tab.
function NavItem({ n, className, on, onClick, tour = true }: { n: NavLink; className: string; on: boolean; onClick?: () => void; tour?: boolean }) {
  const Icon = n.icon;
  const inner = (
    <>
      <Icon className="ic" />
      <span>{n.label}</span>
      {n.needs && <NeedsCount of={n.needs} />}
      {n.external && <span className="nav-ext" aria-hidden="true">↗</span>}
    </>
  );
  if (n.external) {
    return (
      <a href={n.href} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick} aria-label={`${n.label} (opens in a new tab)`}>
        {inner}
      </a>
    );
  }
  return (
    <Link href={n.href} className={className} data-tour={tour ? (n.id === "home" ? "notifs" : n.id) : undefined} aria-current={on ? "page" : undefined} onClick={onClick}>
      {inner}
    </Link>
  );
}

// Mobile-sheet entry that opens the Help panel (and closes the sheet). Split out
// because useHelp() must run inside <HelpProvider>, below AppShell in the tree.
function MobileHelpButton({ onSelect }: { onSelect: () => void }) {
  const { open } = useHelp();
  return (
    <button type="button" className="nav-item" onClick={() => { onSelect(); open(); }}>
      <Ic.q className="ic" />
      <span>Help &amp; support</span>
    </button>
  );
}

const SKIP_HIDDEN: CSSProperties = {
  position: "absolute", width: 1, height: 1, margin: -1, padding: 0, border: 0,
  overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap",
};
const SKIP_SHOWN: CSSProperties = { position: "fixed", top: 10, left: 10, zIndex: 100, textDecoration: "none" };

// The page's first Tab stop: out of sight until a keyboard lands on it, then
// it moves focus past the top bar to the page's own content.
function SkipLink() {
  const [shown, setShown] = useState(false);
  return (
    <a
      href="#main"
      className={shown ? "btn primary" : undefined}
      style={shown ? SKIP_SHOWN : SKIP_HIDDEN}
      onFocus={() => setShown(true)}
      onBlur={() => setShown(false)}
      onClick={e => {
        const main = document.getElementById("main");
        if (!main) return;
        e.preventDefault();
        // Focusable only for this landing, so clicks in the page never focus it.
        main.tabIndex = -1;
        main.focus();
        main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
      }}
    >
      Skip to main content
    </a>
  );
}

/** The logo mark; a new key plays the bubble-and-crumb bounce again. */
function BounceMark({ on }: { on: boolean }) {
  return <span className={`brand-mark ${on ? "land" : ""}`}><BrandMark width={24} height={24} /></span>;
}

// Avatar dropdown: identity + Getting started (relaunch tour) + Help + Theme +
// Sign out. Settings lives in the sidebar and the More sheet, not here too. A disclosure, not an ARIA menu: the trigger says whether it's
// open, and the buttons and links inside are plain Tab stops.
function UserMenu({ user, theme, up = false }: { user: ShellUser; theme: ReturnType<typeof useTheme>; up?: boolean }) {
  const { start } = useTour();
  const { open: openHelp } = useHelp();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    // Escape from inside goes back to the trigger, not to <body>.
    const onKey = (e: KeyboardEvent) => {
      // The Theme menu inside takes its own Escape first.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (ref.current?.contains(document.activeElement)) triggerRef.current?.focus();
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  return (
    <div className="usermenu" ref={ref}>
      <button
        ref={triggerRef}
        type="button"
        className="topbar-icon-btn"
        aria-label="Account menu"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        <span className="avatar sm ink">{user.initials}</span>
        {up && <span className="side-user">{user.name}</span>}
      </button>
      {open && (
        <div className={up ? "usermenu-pop up" : "usermenu-pop"}>
          <div className="usermenu-id">
            <span className="text-sm fw-med truncate" style={{ display: "block" }}>{user.name}</span>
            <span className="text-xs muted truncate" style={{ display: "block" }}>{user.email}</span>
            <span className="text-xs muted truncate" style={{ display: "block", marginTop: 2 }}>{user.workspaceName}</span>
          </div>
          {/* Focus goes back to the trigger first, so the tour and Help return
              it there on close (these items unmount with the menu). */}
          <button type="button" className="usermenu-item" onClick={() => { setOpen(false); triggerRef.current?.focus(); start(); }}>
            Getting started
          </button>
          <button type="button" className="usermenu-item" onClick={() => { setOpen(false); triggerRef.current?.focus(); openHelp(); }}>
            Help &amp; support
          </button>
          {/* Not a <label>: the menu's rows would pass their clicks back to its button. */}
          <div className="usermenu-item usermenu-row">
            <span>Theme</span>
            <Dropdown
              size="sm" ariaLabel="Theme" buttonStyle={{ width: "auto" }}
              value={theme.pref} onChange={v => theme.setPref(v as ThemePref)}
              options={(Object.keys(THEME_LABELS) as ThemePref[]).map(k => ({ value: k, label: THEME_LABELS[k] }))}
            />
          </div>
          <a href="/logout" className="usermenu-item" onClick={dropDrafts}>Sign out</a>
          <div className="text-xs muted" style={{ display: "flex", gap: 10, padding: "8px 12px", borderTop: "var(--border)" }}>
            <a href="https://crumb.localhostlabs.net/terms" target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>Terms</a>
            <a href="https://crumb.localhostlabs.net/privacy" target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>Privacy</a>
          </div>
        </div>
      )}
    </div>
  );
}
