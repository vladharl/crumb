"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { Dropdown, Ic } from "@crumb/ui";
import { NeedsCount } from "@/components/NeedsYou";

/** A page that shares one Settings entry with others (picked in a dropdown). */
export type SettingsPart = { href: string; label: string };
export type SettingsLink = {
  href: string;
  label: string;
  cloudOnly?: boolean;
  /** The pages this entry holds, when more than one. The first is `href`. */
  parts?: SettingsPart[];
  /** Other words people use for it, for "Find a setting" (old names too). */
  keywords?: string;
};
export type SettingsGroup = { title: string; items: SettingsLink[] };

// Grouped by job, in the order a workspace meets them. Pages that do one job
// share an entry (Widget, Integrations, Logs), with a dropdown on the page to
// switch between them, so the list stays short. On a wide screen these take
// the app sidebar over while Settings is open (AppShell); on a narrow one, a
// dropdown above the page. Billing is Cloud-only (Stripe).
export const SETTINGS_GROUPS: SettingsGroup[] = [
  { title: "Workspace", items: [
    { href: "/settings",         label: "General", keywords: "overview setup checklist name workspace" },
    { href: "/settings/team",    label: "Team & roles", keywords: "members invite users people roles permissions" },
    { href: "/settings/billing", label: "Billing", cloudOnly: true, keywords: "plan subscription invoice upgrade" },
  ] },
  { title: "What customers see", items: [
    { href: "/settings/install", label: "Widget", keywords: "install snippet embed branding colors theme logo look",
      parts: [{ href: "/settings/install", label: "Install" }, { href: "/settings/branding", label: "Look and feel" }] },
    { href: "/settings/portal",  label: "Ideas portal", keywords: "public voting board roadmap" },
  ] },
  { title: "Connections", items: [
    { href: "/settings/integrations", label: "Integrations",
      keywords: "slack github jira linear salesforce hubspot stripe intercom discord webhooks api keys mcp oauth",
      parts: [
        { href: "/settings/integrations", label: "Apps" },
        { href: "/settings/webhooks", label: "Webhooks" },
        { href: "/settings/api-keys", label: "API keys" },
      ] },
  ] },
  { title: "Requests", items: [
    { href: "/settings/fields",        label: "Fields", keywords: "custom fields properties" },
    { href: "/settings/scoring",       label: "Scoring", keywords: "rice priority score formula" },
    { href: "/settings/workflow",      label: "Routing", keywords: "workflow queues rules sla reply target decision log" },
    { href: "/settings/product-lines", label: "Product lines", keywords: "portfolio products" },
  ] },
  { title: "Accounts", items: [
    { href: "/settings/account-mapping", label: "Account matching", keywords: "account mapping crm domains" },
  ] },
  { title: "Security", items: [
    { href: "/settings/sso",     label: "Sign-in (SSO, SCIM)", keywords: "sso saml scim okta azure single sign-on" },
    { href: "/settings/privacy", label: "Privacy and AI", keywords: "pii redaction retention ai data" },
    { href: "/settings/audit",   label: "Logs", keywords: "activity log audit security log siem history",
      parts: [{ href: "/settings/audit", label: "Activity" }, { href: "/settings/security-log", label: "Security" }] },
  ] },
  { title: "You", items: [
    { href: "/settings/notifications", label: "Notifications", keywords: "email slack digest alerts preferences" },
  ] },
];

const IS_CLOUD = process.env.NEXT_PUBLIC_CRUMB_EDITION === "cloud";
export const DOCS_URL = "https://crumb.localhostlabs.net/docs";

export function settingsGroups(): SettingsGroup[] {
  return SETTINGS_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((n) => !n.cloudOnly || IS_CLOUD) }))
    .filter((g) => g.items.length > 0);
}

/** The entry a settings page belongs to (its own, or the one holding it). */
export function settingsEntry(pathname: string): SettingsLink | undefined {
  return settingsGroups().flatMap((g) => g.items)
    .find((n) => n.href === pathname || n.parts?.some((p) => p.href === pathname));
}

/** The settings sections as a list, for the app sidebar, with a filter box. */
export function SettingsSideList({ flat = false }: { flat?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [q, setQ] = useState("");
  const current = settingsEntry(pathname);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (g: SettingsGroup, n: SettingsLink) => {
    const hay = `${n.label} ${g.title} ${n.keywords ?? ""} ${(n.parts ?? []).map((p) => p.label).join(" ")}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const groups = settingsGroups()
    .map((g) => ({ ...g, items: g.items.filter((n) => hit(g, n)) }))
    .filter((g) => g.items.length > 0);
  return (
    <div className={flat ? "side-sub flat" : "side-sub"}>
      <label className="side-find">
        <Ic.search className="ic" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            // Enter opens the first match; Escape clears.
            if (e.key === "Enter" && groups[0]) { router.push(groups[0].items[0]!.href); setQ(""); }
            if (e.key === "Escape") setQ("");
          }}
          placeholder="Find a setting"
          aria-label="Find a setting"
        />
      </label>
      {groups.length === 0 && <span className="side-sub-item muted">No setting matches</span>}
      {groups.map((g) => (
        <div key={g.title} className="side-sub-group">
          <span className="side-sub-title">{g.title}</span>
          {g.items.map((n) => (
            <Link key={n.href} href={n.href} className="side-sub-item" aria-current={n === current ? "page" : undefined}>
              <span>{n.label}</span>
              {n.href === "/settings/integrations" && <NeedsCount section="settings" />}
            </Link>
          ))}
        </div>
      ))}
      <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="side-sub-item muted">Documentation ↗</a>
    </div>
  );
}

/** On an entry that holds more than one page: which one, as a dropdown. */
export function SettingsPartPick() {
  const pathname = usePathname();
  const router = useRouter();
  const entry = settingsEntry(pathname);
  if (!entry?.parts) return null;
  return (
    <div className="settings-part">
      <Dropdown
        ariaLabel={`${entry.label}: show`}
        value={pathname}
        onChange={(v) => router.push(v)}
        options={entry.parts.map((p) => ({ value: p.href, label: p.label }))}
      />
    </div>
  );
}

/** Below the wide layout: the same sections as one dropdown above the page. */
export function SettingsNav() {
  const pathname = usePathname();
  const router = useRouter();
  const options = settingsGroups().flatMap((g) => g.items.map((n) => ({ value: n.href, label: n.label, hint: g.title })));
  const current = settingsEntry(pathname);
  return (
    <div className="settings-pick">
      <Dropdown
        ariaLabel="Settings section"
        value={current?.href ?? null}
        placeholder="Choose a section"
        onChange={(v) => router.push(v)}
        options={options}
        searchable
      />
    </div>
  );
}
