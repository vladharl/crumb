import type { FixConfig } from "@crumb/db";

// "Fix with AI" without the clicks (workspaces.fix). Off by default, and tied
// to one repository: choosing another default repository turns it off, so a
// switch made for a test project never reaches the real one. Pure.

export type FixAuto = {
  // Whose bug reports start a fix by themselves.
  //   test  the test customer's (a teammate playing one)
  //   ship  the same, and a change that passes is merged and deployed with no
  //         review, when the repository allows it too (CRUMB_SHIP)
  //   all   every signed-in customer's; a person still merges
  // What a real customer writes never ships without review.
  mode: "off" | "test" | "ship" | "all";
  // The page with the widget where a teammate plays the test customer.
  testUrl: string | null;
  // The admin who turned it on: runs go out in their name.
  by: string | null;
};

export const FIX_AUTO_OFF: FixAuto = { mode: "off", testUrl: null, by: null };

// Runs a day that no one clicked for.
export const MAX_AUTO_RUNS = 20;

export function readTestUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300) return null;
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "https:" || u.username || u.password) return null;
    u.hash = "";
    return u.toString();
  } catch { return null; }
}

export const readFixMode = (v: unknown): FixAuto["mode"] => (v === "test" || v === "ship" || v === "all" ? v : "off");

export function readFixAuto(raw: FixConfig | null | undefined, repo: string | null): FixAuto {
  if (!raw || !repo || raw.repo?.toLowerCase() !== repo.toLowerCase()) return FIX_AUTO_OFF;
  return {
    mode: readFixMode(raw.auto),
    testUrl: readTestUrl(raw.testUrl),
    by: typeof raw.by === "string" ? raw.by : null,
  };
}

// The address the test customer signs in with (settings/install/actions.ts).
// Customers are matched by email, and only the workspace's own secret can sign one.
export const isTestCustomer = (email: string | null, slug: string): boolean =>
  !!email && email.startsWith("preview+") && email.endsWith(`@${slug}.invalid`);

// What the customer sees of a run that nobody clicked for, in four steps.
// Null: a person has it now, and the request's own status says the rest.
export type FixStep = "writing" | "testing" | "shipping" | "shipped";
export function customerStep(run: { status: string; auto: boolean; ship: boolean } | null | undefined): FixStep | null {
  if (!run || !(run.auto || run.ship)) return null;
  if (run.status === "ready") return run.ship ? "testing" : null;
  return run.status === "writing" || run.status === "testing" || run.status === "shipping" || run.status === "shipped" ? run.status : null;
}
