import type { PortalConfig } from "@crumb/db";

// The public idea portal's settings (workspaces.portal). Pure, so the settings
// page, the public pages and the tests share one reading of the stored value.

export type Portal = {
  enabled: boolean;
  approval: "flagged" | "all";
  boards: string[];
  // Accounts with a private "Your team" board.
  privateAccounts: string[];
};

// Every new post waits for a teammate unless an admin switches to "flagged"
// (Vlad's call, 2026-12-20).
export const PORTAL_DEFAULTS: Portal = { enabled: false, approval: "all", boards: [], privateAccounts: [] };

export function readPortal(raw: PortalConfig | null | undefined): Portal {
  const v = raw ?? {};
  return {
    enabled: v.enabled === true,
    approval: v.approval === "flagged" ? "flagged" : "all",
    boards: Array.isArray(v.boards) ? v.boards.filter((b): b is string => typeof b === "string").slice(0, 50) : [],
    privateAccounts: Array.isArray(v.privateAccounts) ? v.privateAccounts.filter((b): b is string => typeof b === "string").slice(0, 500) : [],
  };
}

// The sorts the portal list offers, in menu order.
export const PORTAL_SORTS = [
  { value: "top", label: "Most votes" },
  { value: "trending", label: "Trending" },
  { value: "new", label: "Newest" },
] as const;
export type PortalSort = (typeof PORTAL_SORTS)[number]["value"];

export function readSort(v: string | null | undefined): PortalSort {
  return PORTAL_SORTS.some(s => s.value === v) ? (v as PortalSort) : "top";
}

// Item statuses as the portal names them. Internal ones (review, duplicate)
// read as plain open, so the portal never says a teammate is looking at it.
export const PORTAL_STATUS: Record<string, string> = {
  open: "Open",
  review: "Open",
  planned: "Planned",
  progress: "In progress",
  shipped: "Shipped",
  declined: "Closed",
  deferred: "Closed",
  duplicate: "Merged",
  resolved: "Closed",
};
