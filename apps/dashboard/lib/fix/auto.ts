import type { FixConfig } from "@crumb/db";

// "Fix with AI" without the clicks (workspaces.fix). Off by default, and tied
// to one repository: choosing another default repository turns it all off, so
// a switch made for a test project never reaches the real one. Pure.

import { MAX_CHANGED_LINES, MAX_FILES } from "./rules";

// How much of what the routing rules send to auto-fix really starts.
//   off    nothing starts by itself
//   watch  everything is decided and written down, nothing starts
//   draft  a fix is written and tested; an engineer merges it or doesn't
//   ship   the same, and a change that passes is merged and deployed with no
//          approval, when the repository allows it too (CRUMB_SHIP)
export const DIALS = ["off", "watch", "draft", "ship"] as const;
export type Dial = (typeof DIALS)[number];

export type FixAuto = {
  // Customers' bugs, where a routing rule says auto-fix (lib/flow).
  dial: Dial;
  // What the team allows. Only ever tighter than lib/fix/rules.ts.
  limits: FixLimits;
  // Crumb stopped every automatic start itself: too many bad ones (lib/flow/brake.ts).
  paused: { at: string; bad: number; of: number } | null;
  // Runs before this don't count for the brake: someone looked and went on.
  since: string | null;
  // The admin who turned it on: runs go out in their name.
  by: string | null;
};

export type FixLimits = { lines: number; files: number; perDay: number; never: string[] };

// Runs a day that no one clicked for, and how many one customer can start.
export const MAX_AUTO_RUNS = 20;
export const MAX_PER_CUSTOMER = 3;
export const NEVER_LIMIT = 100;
// Where shipping starts: an admin can raise it once they trust it.
export const SHIP_PER_DAY = 3;
export const DEFAULT_LIMITS: FixLimits = { lines: MAX_CHANGED_LINES, files: MAX_FILES, perDay: MAX_AUTO_RUNS, never: [] };

export const FIX_AUTO_OFF: FixAuto = { dial: "off", limits: DEFAULT_LIMITS, paused: null, since: null, by: null };

export const readDial = (v: unknown): Dial => (v === "watch" || v === "draft" || v === "ship" ? v : "off");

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
    dial: readDial(raw.dial),
    limits: readLimits(raw),
    paused: p && typeof p.at === "string" ? { at: p.at, bad: Number(p.bad) || 0, of: Number(p.of) || 0 } : null,
    since: typeof raw.since === "string" ? raw.since : null,
    by: typeof raw.by === "string" ? raw.by : null,
  };
}

// What the customer sees of a run that ships by itself, in four steps. Null: a
// person has it now, and the request's own status says the rest. A draft shows
// no steps: an engineer may still turn it down.
export type FixStep = "writing" | "testing" | "shipping" | "shipped";
export function customerStep(run: { status: string; ship: boolean } | null | undefined): FixStep | null {
  if (!run?.ship) return null;
  if (run.status === "ready") return "testing";
  return run.status === "writing" || run.status === "testing" || run.status === "shipping" || run.status === "shipped" ? run.status : null;
}
