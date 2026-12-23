// The GitHub issue that carries a fix to the repository's workflow
// (public/crumb-fix.yml), and the labels that come back. Pure.

export const FIX_LABEL = "crumb-fix";
export const READY_LABEL = "crumb-fix-ready";
export const PERSON_LABEL = "crumb-needs-person";
// Crumb asks for it; the workflow obeys only when the repository allows it.
export const SHIP_LABEL = "crumb-ship";
export const SHIPPING_LABEL = "crumb-fix-shipping";
export const SHIPPED_LABEL = "crumb-fix-shipped";
// The app had errors after the deploy: the change is out of the code again.
export const UNDONE_LABEL = "crumb-fix-undone";

const FENCE = "~~~~~~~";

// The title says what the code does wrong, in the model's words. The
// customer's own words, name and account stay in Crumb: the repository, or
// its issues, can be public.
export function issueTitle(summary: string): string {
  const s = summary.replace(/\s+/g, " ").replace(/[`*_<>@#]/g, "").trim().replace(/[.;:]+$/, "");
  if (!s) return "Fix a problem a customer reported";
  return `Fix: ${s.length > 90 ? `${s.slice(0, 89).replace(/\s+\S*$/, "")}…` : s}`;
}

export function issueBody(f: { diff: string; test: string; files: string[]; changed: number; threadUrl: string | null }): string {
  return [
    `Crumb wrote this change from customer feedback: ${f.changed} changed lines in ${f.files.length === 1 ? "1 file" : `${f.files.length} files`}. The Crumb fix workflow tests it and opens a pull request.`,
    `${FENCE}diff\n${f.diff.replace(/\n$/, "")}\n${FENCE}`,
    `Its test:\n\n${FENCE}test\n${f.test.replace(/\n$/, "")}\n${FENCE}`,
    ...(f.threadUrl ? [`Request in Crumb: ${f.threadUrl}`] : []),
  ].join("\n\n");
}

// The pull request in the workflow's comment: only a link into the same
// repository, and only from the workflow's own account.
export function prFromComments(repo: string, comments: Array<{ body?: string | null; user?: { login?: string } | null }>): string | null {
  for (const c of [...comments].reverse()) {
    if (c.user?.login !== "github-actions[bot]") continue;
    const m = (c.body ?? "").match(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/);
    if (m && m[1]!.toLowerCase() === repo.toLowerCase()) return m[0];
  }
  return null;
}
