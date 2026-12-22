import type { FixConfig } from "@crumb/db";

// "Fix with AI" without the clicks (workspaces.fix). Off by default, and tied
// to one repository: choosing another default repository turns it all off, so
// a switch made for a test project never reaches the real one. Pure.

import { MAX_CHANGED_LINES, MAX_FILES } from "./rules";

// How much of what the routing rules send to auto-fix really starts.
//   off    nothing starts by itself
//   watch  everything is decided and written down, nothing starts
//   draft  a fix is written and tested; an engineer merges it or doesn't
export const DIALS = ["off", "watch", "draft"] as const;
export type Dial = (typeof DIALS)[number];

export type FixAuto = {
  // The test customer's (a teammate playing one) bug reports.
  //   test  start a fix
  //   ship  the same, and a change that passes is merged and deployed with no
  //         review, when the repository allows it too (CRUMB_SHIP)
  // What a real customer writes never ships without review.
  mode: "off" | "test" | "ship";
  // Real customers' reports, where a routing rule says auto-fix (lib/flow).
  dial: Dial;
  // What the team allows. Only ever tighter than lib/fix/rules.ts.
  limits: FixLimits;
  // Crumb stopped every automatic start itself: too many bad ones (lib/flow/brake.ts).
  paused: { at: string; bad: number; of: number } | null;
  // Runs before this don't count for the brake: someone looked and went on.
  since: string | null;
  // The page with the widget where a teammate plays the test customer.
  testUrl: string | null;
  // The admin who turned it on: runs go out in their name.
  by: string | null;
};

export type FixLimits = { lines: number; files: number; perDay: number; never: string[] };

// Runs a day that no one clicked for, and how many one customer can start.
export const MAX_AUTO_RUNS = 20;
export const MAX_PER_CUSTOMER = 3;
export const NEVER_LIMIT = 30;
export const DEFAULT_LIMITS: FixLimits = { lines: MAX_CHANGED_LINES, files: MAX_FILES, perDay: MAX_AUTO_RUNS, never: [] };

export const FIX_AUTO_OFF: FixAuto = { mode: "off", dial: "off", limits: DEFAULT_LIMITS, paused: null, since: null, testUrl: null, by: null };

export function readTestUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300) return null;
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "https:" || u.username || u.password) return null;
    u.hash = "";
    return u.toString();
  } catch { return null; }
}

export const readFixMode = (v: unknown): FixAuto["mode"] => (v === "test" || v === "ship" ? v : "off");
export const readDial = (v: unknown): Dial => (v === "watch" || v === "draft" ? v : "off");

// A folder or a file, from the top of the repository: "src/payments", "app/tax.ts".
export function readNever(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((p) => String(p).trim().replace(/^\.?\/+|\/+$/g, "").replace(/\/+/g, "/")).filter((p) => p && p.length <= 200))].slice(0, NEVER_LIMIT);
}

const within = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : hi);

export const readLimits = (raw: { lines?: unknown; files?: unknown; perDay?: unknown; never?: unknown } | null | undefined): FixLimits => ({
  lines: within(raw?.lines, 2, MAX_CHANGED_LINES),
  files: within(raw?.files, 1, MAX_FILES),
  perDay: within(raw?.perDay, 1, MAX_AUTO_RUNS),
  never: readNever(raw?.never),
});

export function readFixAuto(raw: FixConfig | null | undefined, repo: string | null): FixAuto {
  if (!raw || !repo || raw.repo?.toLowerCase() !== repo.toLowerCase()) return FIX_AUTO_OFF;
  const p = raw.paused;
  return {
    mode: readFixMode(raw.auto),
    dial: readDial(raw.dial),
    limits: readLimits(raw),
    paused: p && typeof p.at === "string" ? { at: p.at, bad: Number(p.bad) || 0, of: Number(p.of) || 0 } : null,
    since: typeof raw.since === "string" ? raw.since : null,
    testUrl: readTestUrl(raw.testUrl),
    by: typeof raw.by === "string" ? raw.by : null,
  };
}

// The address the test customer signs in with (settings/install/actions.ts).
// Customers are matched by email, and only the workspace's own secret can sign one.
export const isTestCustomer = (email: string | null, slug: string): boolean =>
  !!email && email.startsWith("preview+") && email.endsWith(`@${slug}.invalid`);

// What the test customer sees of a run, in four steps. Null: a person has it
// now, and the request's own status says the rest. A real customer sees no
// steps: an engineer may still turn the draft down.
export type FixStep = "writing" | "testing" | "shipping" | "shipped";
export function customerStep(run: { status: string; auto: boolean; ship: boolean } | null | undefined, test: boolean): FixStep | null {
  if (!run || !test || !(run.auto || run.ship)) return null;
  if (run.status === "ready") return run.ship ? "testing" : null;
  return run.status === "writing" || run.status === "testing" || run.status === "shipping" || run.status === "shipped" ? run.status : null;
}
