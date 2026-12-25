import type { SetupAnswers } from "@crumb/db";

// The get started guide (/start): what it asks, in order, and what it can
// offer. Pure, so the page, its actions and the OAuth callbacks share it.
// Answers live in workspaces.setup. Whether a tool is connected is always read
// from the connection itself, never from the answer.

export type SetupQuestion = "feedback" | "revenue" | "work";
export const QUESTIONS: readonly SetupQuestion[] = ["feedback", "revenue", "work"];

export type SetupOption = { value: string; label: string };

// "none" is an answer too: the step is done without a tool.
export const OPTIONS: Record<SetupQuestion, readonly SetupOption[]> = {
  feedback: [
    { value: "zendesk", label: "Zendesk" },
    { value: "intercom", label: "Intercom" },
    { value: "freshdesk", label: "Freshdesk" },
    { value: "slack", label: "Slack" },
    { value: "gong", label: "Gong" },
    { value: "github", label: "GitHub issues" },
    { value: "discord", label: "Discord" },
    { value: "board", label: "Canny, Productboard or Aha!" },
    { value: "email", label: "A shared email address" },
    { value: "file", label: "A spreadsheet" },
    { value: "none", label: "Nowhere yet" },
  ],
  revenue: [
    { value: "hubspot", label: "HubSpot" },
    { value: "salesforce", label: "Salesforce" },
    { value: "stripe", label: "Stripe" },
    { value: "intercom", label: "Intercom" },
    { value: "file", label: "A spreadsheet" },
    { value: "none", label: "We don't sort by revenue" },
  ],
  work: [
    { value: "linear", label: "Linear" },
    { value: "jira", label: "Jira" },
    { value: "github", label: "GitHub" },
    { value: "azure_devops", label: "Azure DevOps" },
    { value: "servicenow", label: "ServiceNow" },
    { value: "none", label: "Only in Crumb" },
  ],
};

export const isAnswer = (q: SetupQuestion, v: unknown): v is string =>
  typeof v === "string" && OPTIONS[q].some(o => o.value === v);

export function readSetup(raw: SetupAnswers | null | undefined): SetupAnswers {
  const out: SetupAnswers = {};
  for (const q of QUESTIONS) if (isAnswer(q, raw?.[q])) out[q] = raw![q];
  if (raw?.finishedAt) out.finishedAt = raw.finishedAt;
  return out;
}

export type SetupStepNo = 1 | 2 | 3 | 4 | 5;

/** The step in the address, else the first question still open (4 when none is). */
export function stepFrom(param: string | undefined, done: Record<SetupQuestion, boolean>): SetupStepNo {
  if (param && /^[1-5]$/.test(param)) return Number(param) as SetupStepNo;
  const open = QUESTIONS.findIndex(q => !done[q]);
  return (open < 0 ? 4 : open + 1) as SetupStepNo;
}

// How a customer hears back when their request didn't come through Crumb
// itself, named after where the team already talks to them. Null: nobody to
// email (a GitHub or Discord author has no address), or Crumb always emails.
export function replyPlace(feedback: string | undefined): string | null {
  switch (feedback) {
    case "zendesk": return "You reply in Zendesk";
    case "intercom": return "You reply in Intercom";
    case "freshdesk": return "You reply in Freshdesk";
    case "slack": case "gong": case "board": case "email": case "file": return "You tell them yourself";
    default: return null;
  }
}

// Set in the browser when a connection starts from the guide, so the provider's
// callback (lib/integrations/callback.ts) comes back here and not to Settings.
// It holds only the step, and lives as long as the signed state (10 minutes).
export const RETURN_COOKIE = "crumb_start_step";
export const RETURN_COOKIE_SECONDS = 600;

export function returnStep(cookieHeader: string | null): "1" | "2" | "3" | null {
  const m = /(?:^|;\s*)crumb_start_step=([123])(?:;|$)/.exec(cookieHeader ?? "");
  return (m?.[1] as "1" | "2" | "3" | undefined) ?? null;
}
