import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import type { Session } from "./auth";
import { log } from "./log";
import { may } from "./permissions";
import { isActiveStatus } from "./stripe";
import { isCloud } from "./tier";

// Self-serve startup and open-source program: Team free for 12 months, with no
// human approval and no Stripe coupon. The grant reuses the reverse trial
// (lib/entitlements inTrial): trial_ends_at moves to a year from now.
//
//   Open source  a public, non-fork, non-archived GitHub repo whose license is
//                OSI-approved (checked through the GitHub API).
//   Startup      the admin confirms the terms (under 3 years old, under $5M
//                raised) and their sign-in email is on the startup's domain.

export const PROGRAM_DAYS = 365;

// Results travel back to Billing as a code, never as free text in the URL, so a
// crafted link can't put its own words on the page.
export const PROGRAM_MESSAGES = {
  repo_link: "Enter a GitHub repository link, like https://github.com/owner/repo.",
  github_down: "Couldn't reach GitHub just now. Try again in a minute.",
  not_public: "That repository isn't public on GitHub.",
  fork: "Use the main repository, not a fork.",
  archived: "That repository is archived.",
  license: "GitHub doesn't show an OSI-approved license on that repository. Reply to any Crumb email if it should qualify.",
  terms: "Please confirm the program terms.",
  website: "Enter your startup's website, like example.com.",
  work_email: "Sign in with your work email on your startup's domain to apply.",
  domain: "Your sign-in email must be on your startup's domain to apply.",
  cloud: "The program is for Crumb Cloud.",
  admin: "Your role can't apply for this.",
  paid: "This workspace already has a paid plan.",
  joined: "This workspace is already in the program.",
  kind: "Pick open source or startup.",
  taken: "That project or domain is already in the program with another workspace.",
} as const;
export type ProgramCode = keyof typeof PROGRAM_MESSAGES;
export const isProgramCode = (c: string): c is ProgramCode => Object.hasOwn(PROGRAM_MESSAGES, c);

// OSI-approved SPDX ids GitHub detects most often. An unlisted OSI license
// is refused here; the applicant can still write in.
const OSI = new Set([
  "MIT", "Apache-2.0", "GPL-2.0", "GPL-3.0", "AGPL-3.0", "LGPL-2.1", "LGPL-3.0", "BSD-2-Clause",
  "BSD-3-Clause", "MPL-2.0", "ISC", "EPL-2.0", "EPL-1.0", "0BSD", "Zlib", "BSL-1.0", "Unlicense",
  "EUPL-1.2", "OSL-3.0", "Artistic-2.0", "ECL-2.0", "MS-PL", "UPL-1.0", "PostgreSQL", "NCSA",
]);

const REPO_RE = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;

export type Check = { ok: true; grant: string } | { ok: false; error: ProgramCode };

export function parseRepo(input: string): { owner: string; repo: string } | null {
  const m = REPO_RE.exec(input.trim());
  return m ? { owner: m[1]!, repo: m[2]! } : null;
}

export async function checkOpenSource(input: string, fetcher: typeof fetch = fetch): Promise<Check> {
  const r = parseRepo(input);
  if (!r) return { ok: false, error: "repo_link" };
  let res: Response;
  try {
    res = await fetcher(`https://api.github.com/repos/${r.owner}/${r.repo}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "crumb-programs" },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, error: "github_down" };
  }
  if (res.status === 404) return { ok: false, error: "not_public" };
  if (!res.ok) return { ok: false, error: "github_down" };
  const j = await res.json() as { private?: boolean; fork?: boolean; archived?: boolean; full_name?: string; license?: { spdx_id?: string } | null };
  if (j.private) return { ok: false, error: "not_public" };
  if (j.fork) return { ok: false, error: "fork" };
  if (j.archived) return { ok: false, error: "archived" };
  const spdx = j.license?.spdx_id ?? "";
  if (!OSI.has(spdx)) return { ok: false, error: "license" };
  return { ok: true, grant: `oss:${(j.full_name ?? `${r.owner}/${r.repo}`).toLowerCase()}` };
}

const DOMAIN_RE = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/?.*$/i;
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "live.com"]);

export function checkStartup(website: string, adminEmail: string, attested: boolean): Check {
  if (!attested) return { ok: false, error: "terms" };
  const m = DOMAIN_RE.exec(website.trim());
  if (!m) return { ok: false, error: "website" };
  const domain = m[1]!.toLowerCase();
  const emailDomain = adminEmail.split("@")[1]?.toLowerCase() ?? "";
  if (FREE_MAIL.has(emailDomain)) return { ok: false, error: "work_email" };
  if (emailDomain !== domain && !emailDomain.endsWith(`.${domain}`)) return { ok: false, error: "domain" };
  return { ok: true, grant: `startup:${domain}` };
}

// One grant per workspace, and one workspace per repo or domain.
export async function grantProgram(workspaceId: string, grant: string): Promise<boolean> {
  const [taken] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.programGrant, grant)).limit(1);
  if (taken) return false;
  const ends = new Date(Date.now() + PROGRAM_DAYS * 86_400_000);
  const rows = await db.update(workspaces)
    .set({ programGrant: grant, trialEndsAt: ends })
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.programGrant)))
    .returning({ id: workspaces.id });
  if (rows.length) log.info("program granted", { scope: "crumb/programs", grant });
  return rows.length > 0;
}

/** Checks an application and grants it at once: "ok", or what stood in the way. */
export async function applyToProgram({ workspace, user }: Session, input: { kind: string; repo: string; website: string; attest: boolean }): Promise<ProgramCode | "ok"> {
  if (!isCloud()) return "cloud";
  if (!may(user, "billing.manage")) return "admin";
  if (isActiveStatus(workspace.subscriptionStatus)) return "paid";
  if (workspace.programGrant) return "joined";
  const check: Check = input.kind === "oss" ? await checkOpenSource(input.repo) : input.kind === "startup" ? checkStartup(input.website, user.email, input.attest) : { ok: false, error: "kind" };
  if (!check.ok) return check.error;
  return (await grantProgram(workspace.id, check.grant)) ? "ok" : "taken";
}
