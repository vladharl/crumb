"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import { NeedsCount } from "@/components/NeedsYou";

export type SettingsLink = { href: string; label: string; cloudOnly?: boolean };
export type SettingsGroup = { title: string; items: SettingsLink[] };

// Grouped by job, in the order a workspace meets them: the workspace itself,
// what customers see, what it connects to, the data it keeps, who may get in,
// and the one personal page. On a wide screen these take the app sidebar over
// while Settings is open (AppShell); on a narrow one, a dropdown above the page.
// Billing is Cloud-only (Stripe), hidden on the community edition.
export const SETTINGS_GROUPS: SettingsGroup[] = [
  { title: "Workspace", items: [
    { href: "/settings",         label: "General" },
    { href: "/settings/team",    label: "Team & roles" },
    { href: "/settings/billing", label: "Billing", cloudOnly: true },
  ] },
  { title: "Customers see", items: [
    { href: "/settings/install",  label: "Install widget" },
    { href: "/settings/branding", label: "Branding" },
    { href: "/settings/portal",   label: "Ideas portal" },
  ] },
  { title: "Connect", items: [
    { href: "/settings/integrations", label: "Integrations" },
    { href: "/settings/webhooks",     label: "Webhooks" },
    { href: "/settings/api-keys",     label: "API keys" },
  ] },
  { title: "How you work", items: [
    { href: "/settings/fields",          label: "Custom fields" },
    { href: "/settings/scoring",         label: "Scoring" },
    { href: "/settings/workflow",        label: "Workflow" },
    { href: "/settings/product-lines",   label: "Product lines" },
    { href: "/settings/account-mapping", label: "Account mapping" },
  ] },
  { title: "Security", items: [
    { href: "/settings/sso",          label: "SSO and SCIM" },
    { href: "/settings/privacy",      label: "Privacy and AI" },
    { href: "/settings/audit",        label: "Activity log" },
    { href: "/settings/security-log", label: "Security log" },
  ] },
  { title: "You", items: [
    { href: "/settings/notifications", label: "Notifications" },
  ] },
];

const IS_CLOUD = process.env.NEXT_PUBLIC_CRUMB_EDITION === "cloud";
export const DOCS_URL = "https://crumb.localhostlabs.net/docs";

export function settingsGroups(): SettingsGroup[] {
  return SETTINGS_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((n) => !n.cloudOnly || IS_CLOUD) }))
    .filter((g) => g.items.length > 0);
}

/** The settings sections as a list, for the app sidebar. */
export function SettingsSideList({ flat = false }: { flat?: boolean }) {
  const pathname = usePathname();
  return (
    <div className={flat ? "side-sub flat" : "side-sub"}>
      {settingsGroups().map((g) => (
        <div key={g.title} className="side-sub-group">
          <span className="side-sub-title">{g.title}</span>
          {g.items.map((n) => (
            <Link key={n.href} href={n.href} className="side-sub-item" aria-current={pathname === n.href ? "page" : undefined}>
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

/** Below the wide layout: the same sections as one dropdown above the page. */
export function SettingsNav() {
  const pathname = usePathname();
  const router = useRouter();
  const options = settingsGroups().flatMap((g) => g.items.map((n) => ({ value: n.href, label: n.label, hint: g.title })));
  return (
    <div className="settings-pick">
      <Dropdown
        ariaLabel="Settings section"
        value={options.some((o) => o.value === pathname) ? pathname : null}
        placeholder="Choose a section"
        onChange={(v) => router.push(v)}
        options={options}
        searchable
      />
    </div>
  );
}
