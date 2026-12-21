"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandMark, Ic } from "@crumb/ui";
import { ConfirmProvider } from "@/components/confirm";
import { inert } from "@/components/Dialog";
import { ToastProvider } from "@/components/toast";
import { TourProvider, TourLauncher, useTour } from "@/components/tour";
import { CommandProvider, CommandButton, type CommandGroup, type CommandItem } from "@/components/CommandPalette";
import { HelpProvider, HelpButton, useHelp } from "@/components/HelpPanel";
import { NeedsYouProvider, NeedsCount } from "@/components/NeedsYou";
import { NavGlide } from "@/components/NavGlide";
import type { NeedsItem, NeedsSection } from "@/lib/needs-you";
import { SettingsSideList, settingsGroups } from "./settings/SettingsNav";
import { DemoContext } from "@/components/demo-context";
import { useTheme, THEME_LABELS, type ThemePref } from "@/components/theme";

type NavLink = {
  id: string;
  href: string;
  label: string;
  icon: (typeof Ic)[keyof typeof Ic];
  match?: (path: string) => boolean;
  /** Which "Needs you" items this link counts. */
  needs?: NeedsSection;
  /** Pages that sit under this one, always listed beneath it. */
  subs?: { href: string; label: string }[];
  /** Opens a public page in a new tab. */
  external?: boolean;
};
type NavGroup = { title: string; links: NavLink[] };

// Insights' own pages. Each used to hide in the Insights "More" menu or a
// card link; now they sit under Insights in the sidebar and the More sheet.
const INSIGHTS_SUBS = [
  { href: "/insights/dashboards", label: "Dashboards" },
  { href: "/insights/portfolio",  label: "Portfolio" },
  { href: "/insights/decisions",  label: "Decision log" },
];
// Signals' own pages: feedback analytics at volume.
const SIGNALS_SUBS = [
  { href: "/signals/topics",   label: "Topics" },
  { href: "/signals/releases", label: "Release compare" },
  { href: "/signals/alerts",   label: "Alerts" },
  { href: "/signals/impact",   label: "Impact" },
];
const onSignalsSub = (p: string) => SIGNALS_SUBS.some(s => p === s.href || p.startsWith(`${s.href}/`));
const onSub = (p: string) => INSIGHTS_SUBS.some(s => p === s.href || p.startsWith(`${s.href}/`));

// Destinations, grouped by the job they do. Wide screens list them in the
// sidebar under "Needs you" (which replaced the notification bell); narrow ones
// keep the first few in a bottom tab bar and the rest, same groups, under More.
// Settings closes the list and, once open, takes the sidebar over.
function navGroups(showAsk: boolean, portalHref: string | null): NavGroup[] {
  return [
    { title: "Listen", links: [
      { id: "inbox", href: "/inbox", label: "Inbox", icon: Ic.inbox,
        match: p => p === "/inbox" || p.startsWith("/thread"), needs: "inbox" },
      { id: "accounts", href: "/accounts", label: "Accounts", icon: Ic.building,
        match: p => p.startsWith("/accounts") },
      // Crumb Line: what customers told the assistant, on Cloud (as Ask).
      ...(showAsk ? [{ id: "line", href: "/line", label: "Conversations", icon: Ic.chat, match: (p: string) => p.startsWith("/line") }] : []),
    ] },
    { title: "Plan", links: [
      { id: "initiatives", href: "/initiatives", label: "Initiatives", icon: Ic.road,
        match: p => p.startsWith("/initiatives") },
      { id: "areas", href: "/areas", label: "Map", icon: Ic.globe,
        match: p => p.startsWith("/areas") },
    ] },
    { title: "Learn", links: [
      { id: "insights", href: "/insights", label: "Insights", icon: Ic.chart,
        match: p => p === "/insights" || (p.startsWith("/insights/") && !onSub(p)), subs: INSIGHTS_SUBS },
      { id: "signals", href: "/signals", label: "Signals", icon: Ic.pulse,
        match: p => p === "/signals" || (p.startsWith("/signals/") && !onSignalsSub(p)), subs: SIGNALS_SUBS },
      // "Ask your feedback" (feature 5), on Cloud. Workspaces without the AI
      // plan see it too and land on its upgrade notice. Self-host hides it.
      ...(showAsk ? [{ id: "ask", href: "/ask", label: "Ask", icon: Ic.sparkle, match: (p: string) => p === "/ask" }] : []),
    ] },
    { title: "Tell", links: [
      { id: "changelog", href: "/changelog", label: "Changelog", icon: Ic.doc,
        match: p => p.startsWith("/changelog") },
      { id: "notices", href: "/notices", label: "Notices", icon: Ic.send,
        match: p => p.startsWith("/notices") },
      // The live portal when it's published, else its settings page.
      portalHref
        ? { id: "portal", href: portalHref, label: "Ideas portal", icon: Ic.idea, external: true, match: () => false }
        : { id: "portal", href: "/settings/portal", label: "Ideas portal", icon: Ic.idea, match: () => false },
    ] },
  ];
}

// ⌘K actions. `roles` hides what a role can't do: viewers can't compose or
// create initiatives, and only admins invite. /inbox, /initiatives and
// /settings/team open their form when they see the param.
const ACTIONS: CommandItem[] = [
  { label: "Compose feedback", href: "/inbox?compose=1", keywords: "new create log on behalf customer email call", roles: ["admin", "pm"] },
  { label: "New initiative", href: "/initiatives?new=1", keywords: "create theme roadmap", roles: ["admin", "pm"] },
  { label: "Invite a teammate", href: "/settings/team?invite=1", keywords: "member add user team", roles: ["admin"] },
  { label: "New notice", href: "/notices?new=1", keywords: "mass notify everyone shipped email braze marketing cloud announce", roles: ["admin", "pm"] },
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
const NEEDS_ITEM: CommandItem = { label: "Needs you", href: "/needs-you", keywords: "notifications bell activity mentions replies todo" };

export type ShellUser = {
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
  const ember = "color:#2F5BFF;font:600 14px/1.5 ui-sans-serif,system-ui";
  const mute = "color:#8A8278;font:400 12px/1.6 ui-sans-serif,system-ui";
  const ink = "color:#3A3946;font:400 12px/1.6 ui-sans-serif,system-ui";
  console.log(
    "%cCrumb%c  ·  follow the trail.\n" +
      "%cReading the console? That's the kind of follow-through Crumb runs on.\n" +
      "It's open source. Self-host it, read the source, make it yours.",
    ember, mute, ink,
  );
}

// Tabs the phone bar shows; the rest wait under More.
const BAR_IDS = new Set(["inbox", "initiatives", "insights"]);

export function AppShell({ user, showAsk = false, portalHref = null, tourDone = true, supportEnabled = false, demo = false, needs = [], sideMini = false, children }: { user: ShellUser; showAsk?: boolean; portalHref?: string | null; tourDone?: boolean; supportEnabled?: boolean; demo?: boolean; needs?: NeedsItem[]; sideMini?: boolean; children: ReactNode }) {
  const pathname = usePathname();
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
  const [backHref, setBackHref] = useState("/inbox");
  useEffect(() => { if (!pathname.startsWith("/settings")) setBackHref(pathname); }, [pathname]);

  const groups = navGroups(showAsk, portalHref);
  const tabs = groups.flatMap(g => g.links);
  const active = tabs.find(n => (n.match ?? (p => p === n.href))(pathname));
  const activeSub = INSIGHTS_SUBS.find(s => pathname === s.href || pathname.startsWith(`${s.href}/`));
  const onSettings = pathname.startsWith("/settings");
  const onNeeds = pathname === "/needs-you";
  const label = active?.label ?? activeSub?.label ?? (onNeeds ? "Needs you" : onSettings ? "Settings" : "");
  // The More sheet: the same groups, less what the tab bar shows. Insights'
  // own pages come along even though Insights itself is a tab.
  const moreGroups = groups
    .map(g => ({ ...g, links: g.links.flatMap<NavLink>(n => BAR_IDS.has(n.id)
      ? (n.subs ?? []).map(s => ({ id: s.href, href: s.href, label: s.label, icon: n.icon, match: (p: string) => p === s.href || p.startsWith(`${s.href}/`) }))
      : [n]) }))
    .filter(g => g.links.length > 0);
  const moreActive = open || onSettings || moreGroups.some(g => g.links.some(n => (n.match ?? (p => p === n.href))(pathname)));
  // The current section's link says so (aria-current); globals.css styles
  // the active link on it.
  const current = (on: boolean) => ({ "aria-current": on ? ("page" as const) : undefined });

  const paletteGroups: CommandGroup[] = [
    { label: "Actions", items: ACTIONS },
    { label: "Go to", items: [
      ...tabs.filter(n => !n.external).flatMap(n => [{ label: n.label, href: n.href }, ...(n.subs ?? []).map(s => ({ label: s.label, href: s.href }))]),
      NEEDS_ITEM,
    ] },
    { label: "Settings", items: SETTINGS_ITEMS },
  ];

  return (
    <ConfirmProvider>
    <ToastProvider>
    <TourProvider autoStart={!tourDone}>
    <CommandProvider groups={paletteGroups}>
    <HelpProvider supportEnabled={supportEnabled} userEmail={user.email}>
    <NeedsYouProvider initial={needs}>
    <div className="app" data-side={mini && !onSettings ? "mini" : undefined}>
      <SkipLink />

      {/* Wide screens: one sidebar. Settings opens into its sections. */}
      <aside className="side" aria-label="App">
        <div className="side-head">
          <Link href="/inbox" className="side-brand">
            <BrandMark width={24} height={24} />
            <span className="side-brand-text">
              <span className="topbar-name">Crumb</span>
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
            <Link href="/needs-you" className="side-item needs" data-tour="notifs" title={mini ? "Needs you" : undefined} {...current(onNeeds)}>
              <Ic.check className="ic" />
              <span>Needs you</span>
              <NeedsCount strong />
            </Link>
            {groups.map(g => (
              <div key={g.title} className="side-group" role="group" aria-label={g.title}>
                <span className="side-group-title" aria-hidden="true">{g.title}</span>
                {g.links.map(n => (
                  <div key={n.id} className="side-group-links" data-glide-parent="">
                    <NavItem n={n} className="side-item" on={n === active} tip={mini} />
                    {n.subs && (
                      <div className="side-sub" data-folded={mini ? "" : undefined} {...inert(mini)}>
                        {n.subs.map(sub => (
                          <Link key={sub.href} href={sub.href} className="side-sub-item" {...current(sub === activeSub)}>{sub.label}</Link>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))}
            <div className="side-rule" />
            <Link href="/settings" className="side-item" data-tour="settings" title={mini ? "Settings" : undefined}>
              <Ic.settings className="ic" />
              <span>Settings</span>
              <NeedsCount section="settings" />
            </Link>
          </nav>
        )}
        <div className="side-foot">
          <UserMenu user={user} theme={theme} up />
          <HelpButton />
        </div>
      </aside>

      {/* Narrow screens: a slim top bar, and a tab bar at the bottom. */}
      <header className="topbar">
        <Link href="/inbox" className="topbar-brand">
          <BrandMark width={24} height={24} />
          <span className="topbar-name">Crumb</span>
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
        {moreGroups.map(g => (
          <div key={g.title} className="nav-group" role="group" aria-label={g.title}>
            <span className="nav-group-title" aria-hidden="true">{g.title}</span>
            {g.links.map(n => (
              <NavItem key={n.id} n={n} className="nav-item" on={(n.match ?? (p => p === n.href))(pathname)} onClick={() => setOpen(false)} tour={false} />
            ))}
          </div>
        ))}
        <div className="side-rule" />
        <Link href="/settings" className="nav-item" {...current(onSettings)} onClick={() => setOpen(false)}>
          <Ic.settings className="ic" />
          <span>Settings</span>
          <NeedsCount section="settings" />
        </Link>
        {/* Focus goes to the More tab first: Help returns focus to what had it
            when it opened, and this item is about to go inert. */}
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
        <DemoContext.Provider value={demo}>{children}</DemoContext.Provider>
      </main>

      <nav className="tabbar" aria-label="Sections">
        <NavGlide inner=".tab-pill" watch={`${pathname}|${open}`} />
        <Link href="/needs-you" className="tab needs" data-tour="notifs" {...current(onNeeds)}>
          <span className="tab-pill"><Ic.check className="ic" /><NeedsCount strong /></span>
          <span>Needs you</span>
        </Link>
        {tabs.filter(n => BAR_IDS.has(n.id)).map(n => {
          const Icon = n.icon;
          return (
            <Link key={n.id} href={n.href} className="tab" data-tour={n.id} {...current(n === active || (n.subs != null && activeSub != null && !open))}>
              <span className="tab-pill"><Icon className="ic" />{n.needs && <NeedsCount section={n.needs} />}</span>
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
          <span className="tab-pill"><Ic.more className="ic" /><NeedsCount section="settings" /></span>
          <span>More</span>
        </button>
      </nav>
    </div>
    </NeedsYouProvider>
    </HelpProvider>
    </CommandProvider>
    </TourProvider>
    </ToastProvider>
    </ConfirmProvider>
  );
}

// One destination: a link in the app, or a public page in a new tab.
function NavItem({ n, className, on, onClick, tour = true, tip = false }: { n: NavLink; className: string; on: boolean; onClick?: () => void; tour?: boolean; tip?: boolean }) {
  const Icon = n.icon;
  const inner = (
    <>
      <Icon className="ic" />
      <span>{n.label}</span>
      {n.needs && <NeedsCount section={n.needs} />}
      {n.external && <span className="nav-ext" aria-hidden="true">↗</span>}
    </>
  );
  if (n.external) {
    return (
      <a href={n.href} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick} aria-label={`${n.label} (opens in a new tab)`} title={tip ? n.label : undefined}>
        {inner}
      </a>
    );
  }
  return (
    <Link href={n.href} className={className} data-tour={tour ? n.id : undefined} aria-current={on ? "page" : undefined} onClick={onClick} title={tip ? n.label : undefined}>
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
      if (e.key !== "Escape") return;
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
          {/* Theme: one dropdown (native, so the phone gets its own picker). */}
          <label className="usermenu-item usermenu-row">
            <span>Theme</span>
            <select
              className="usermenu-select"
              value={theme.pref}
              onChange={e => theme.setPref(e.target.value as ThemePref)}
            >
              {(Object.keys(THEME_LABELS) as ThemePref[]).map(k => (
                <option key={k} value={k}>{THEME_LABELS[k]}</option>
              ))}
            </select>
          </label>
          <a href="/logout" className="usermenu-item">Sign out</a>
          <div className="text-xs muted" style={{ display: "flex", gap: 10, padding: "8px 12px", borderTop: "var(--border)" }}>
            <a href="https://crumb.localhostlabs.net/terms" target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>Terms</a>
            <a href="https://crumb.localhostlabs.net/privacy" target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>Privacy</a>
          </div>
        </div>
      )}
    </div>
  );
}
