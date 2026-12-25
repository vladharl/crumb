import "server-only";
import type { Workspace } from "@crumb/db";
import { isCloud, isSelfHost } from "./tier";
// Use the @/ specifier (not "./stripe") so the community-edition webpack alias
// in next.config swaps this for the SDK-free stub. A relative import here would
// drag the real lib/stripe.ts (and the `stripe` package) into every bundle,
// since entitlements is imported app-wide.
import { isActiveStatus } from "@/lib/stripe";

// Per-workspace feature entitlements. The tier gate (`isCloud()`) answers
// "is this deployment the hosted product?"; this layer answers "is THIS
// workspace allowed to use feature X?" — driven by its Stripe plan.
//
// The billing columns (`workspaces.plan_id`, `subscription_status`) are kept
// in sync by the Stripe webhook (app/api/v1/stripe/webhook). `plan_id` comes
// from the price's lookup_key ("team" | "growth"); unknown / unset → "free".
//
// Policy (see lib/tier.ts header for the OSS-vs-Cloud rationale):
//   - AI + Session Record are hard Cloud-only AND plan-gated. `hasFeature`
//     requires isCloud(), so they're always off on self-host regardless of BYO
//     keys.
//   - Integrations (Linear/Jira/GitHub and the rest) are capability-gated: self-host
//     unlocks them by bringing their own OAuth app creds (the `*Configured()`
//     checks). On Cloud they additionally require the "integrations" plan
//     feature, since Cloud supplies the shared OAuth apps. Use
//     `integrationsAllowed()` for that combined rule.
//   - "ai" is on every Cloud plan, Free included, with an allowance per plan
//     (lib/usage). What costs more or works on its own has its own feature:
//     "ai_agents" (Crumb Line, topics, the background reviewer), "fix" (Fix
//     with AI, started by a teammate) and "auto_fix" (started by the rules).
//   - Slack is on every Cloud plan too: use `slackAllowed()`.

export type Feature = "ai" | "ai_agents" | "fix" | "auto_fix" | "session_record" | "slack" | "integrations" | "usage_analytics";
export type Plan = "free" | "team" | "growth";

// Which features each plan unlocks. Tune freely as pricing evolves; this is
// the single source of truth for the plan→feature mapping. PLAN_FEATURES below
// is how customers read it; tests/unit/billing-plans.test.ts keeps them in step.
export const PLAN_FEATURE_MAP: Record<Plan, readonly Feature[]> = {
  free: ["ai", "slack"],
  team: ["ai", "ai_agents", "fix", "slack", "integrations", "usage_analytics"],
  growth: ["ai", "ai_agents", "fix", "auto_fix", "slack", "integrations", "session_record", "usage_analytics"],
};

// What each plan includes, one customer-visible line per feature with the
// plans that include it. The billing page's plan cards and the upgrade notice
// render from this, so the copy can't promise what the code doesn't gate.
// Matches the public pricing page.
//   feature: the entitlement that enforces the line (null = not plan-gated)
//   limits:  per-plan monthly allowance, mirroring the caps in lib/usage.ts
export type PlanFeature = {
  label: string;
  plans: readonly Plan[];
  feature: Feature | null;
  limits?: Partial<Record<Plan, string>>;
};

const EVERY_PLAN: readonly Plan[] = ["free", "team", "growth"];
const PAID_PLANS: readonly Plan[] = ["team", "growth"];

export const PLAN_FEATURES: readonly PlanFeature[] = [
  { label: "Capture, triage, replies and status flow", plans: EVERY_PLAN, feature: null },
  { label: "Feedback widget and in-app roadmap", plans: EVERY_PLAN, feature: null },
  { label: "Customer emails for replies and status changes", plans: EVERY_PLAN, feature: null },
  {
    label: "AI: sorting, drafts, Ask and summaries",
    plans: EVERY_PLAN,
    feature: "ai",
    limits: { free: "50 actions a month", team: "2,000 actions a month", growth: "10,000 actions a month" },
  },
  { label: "Slack", plans: EVERY_PLAN, feature: "slack" },
  { label: "Chat assistant, topics and background reviewer", plans: PAID_PLANS, feature: "ai_agents" },
  { label: "Fix with AI: code fixes your team starts", plans: PAID_PLANS, feature: "fix" },
  { label: "Auto-fix: code fixes your rules start", plans: ["growth"], feature: "auto_fix" },
  { label: "One-click Linear, Jira and GitHub", plans: PAID_PLANS, feature: "integrations" },
  { label: "CRM sync for HubSpot and Salesforce", plans: PAID_PLANS, feature: "integrations" },
  { label: "Feedback connectors for Intercom, Freshdesk, Gong and more", plans: PAID_PLANS, feature: "integrations" },
  {
    label: "Product usage analytics",
    plans: PAID_PLANS,
    feature: "usage_analytics",
    limits: { team: "500,000 events a month", growth: "2,000,000 events a month" },
  },
  { label: "Session replay", plans: ["growth"], feature: "session_record", limits: { growth: "5 GB a month" } },
  { label: "Priority support", plans: ["growth"], feature: null },
];

// What an Enterprise contract (workspaces.enterprise) adds to its plan, for the
// billing page: the gates in lib/sso-gate and lib/privacy/phi-gate.
export const ENTERPRISE_FEATURES = ["Single sign-on and SCIM", "Health information protection"] as const;

const PLAN_NAMES: Record<Plan, string> = { free: "Free", team: "Team", growth: "Growth" };

const KNOWN_PLANS = new Set<Plan>(["free", "team", "growth"]);

function normalizePlan(planId: string | null | undefined): Plan {
  if (planId && KNOWN_PLANS.has(planId as Plan)) return planId as Plan;
  // Unknown lookup_key or a raw Stripe price id we couldn't map → no paid
  // entitlements. Fail closed.
  return "free";
}

// Customer-facing name for a raw plan id ("team" → "Team"). Unknown ids read
// as Free, the same way entitlements treat them.
export function planDisplayName(planId: string | null | undefined): string {
  return PLAN_NAMES[normalizePlan(planId)];
}

// The effective plan for a workspace, accounting for tier + subscription
// health. Self-host has no Cloud plan concept (always "free" here — its
// features come from the tier/creds gates, not this map). On Cloud, a
// lapsed/canceled/missing subscription collapses to "free".
// A workspace in its reverse trial (no paid subscription yet, trial_ends_at in
// the future) counts as Team, AI included. Callers that pass only planId and
// subscriptionStatus see no trial, so a query for them selects trialEndsAt too.
export type PlanFields = Pick<Workspace, "planId" | "subscriptionStatus" | "trialEndsAt">;

export function inTrial(ws: PlanFields, now: Date = new Date()): boolean {
  return isCloud() && !isActiveStatus(ws.subscriptionStatus) && !!ws.trialEndsAt && ws.trialEndsAt > now;
}

export function workspacePlan(ws: PlanFields): Plan {
  if (!isCloud()) return "free";
  if (!isActiveStatus(ws.subscriptionStatus)) return inTrial(ws) ? "team" : "free";
  return normalizePlan(ws.planId);
}

const AI_FEATURES = new Set<Feature>(["ai", "ai_agents", "fix", "auto_fix"]);

// True when the workspace's plan unlocks `feature` AND this is a Cloud
// deployment. Hard cloud-only by construction: self-host → always false.
// A workspace that turned AI off (workspaces.ai_disabled) has no AI feature when
// the caller passes that column; lib/usage consumeAi enforces it either way.
export function hasFeature(
  ws: PlanFields & { aiDisabled?: boolean },
  feature: Feature,
): boolean {
  if (!isCloud()) return false;
  if (AI_FEATURES.has(feature) && ws.aiDisabled === true) return false;
  return PLAN_FEATURE_MAP[workspacePlan(ws)].includes(feature);
}

// Combined rule for third-party integrations. Self-host: allowed (the
// per-provider `*Configured()` creds check still gates actual availability).
// Cloud: requires the "integrations" plan feature.
export function integrationsAllowed(
  ws: PlanFields,
): boolean {
  return isSelfHost() || hasFeature(ws, "integrations");
}

// Slack is on every Cloud plan. Self-host: its own Slack app, as above.
export function slackAllowed(ws: PlanFields): boolean {
  return isSelfHost() || hasFeature(ws, "slack");
}

// Usage-event ingestion + the non-AI usage surfaces (account signals, churn,
// breadcrumb, initiative impact). Capability-gated like integrations: self-host
// gets it (it's just data, no AI cost; the surfaces render zeros when empty),
// Cloud requires the "usage_analytics" plan feature. The AI usage-query path
// gates separately on hasFeature(ws, "ai") and lives under ee/.
export function usageAnalyticsAllowed(
  ws: PlanFields,
): boolean {
  return isSelfHost() || hasFeature(ws, "usage_analytics");
}
