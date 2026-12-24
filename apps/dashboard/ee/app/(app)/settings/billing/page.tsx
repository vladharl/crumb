import { may } from "@/lib/permissions";
import { Card, CardHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { isCloud } from "@/lib/tier";
import {
  stripeConfigured, stripeKeyMisconfigured, isActiveStatus, planPrices,
  type BillingInterval, type PaidPlan,
} from "@/lib/stripe";
import { ENTERPRISE_FEATURES, PLAN_FEATURES, hasFeature, inTrial, planDisplayName, workspacePlan, type Feature, type Plan } from "@/lib/entitlements";
import { getUsageSummary, TRIAL_AI_CAP, type AiMetric, type UsageLine } from "@/lib/usage";
import { formatDate } from "@/lib/timefmt";
import { log } from "@/lib/log";
import { applyForProgram } from "./actions";
import { PROGRAM_MESSAGES, isProgramCode } from "@/lib/programs";
import { PlanPicker, ManageButton, CheckoutReturn, FeatureList, type FeatureLine, type PlanCard } from "./BillingActions";

const USAGE_LABEL: Record<UsageLine["metric"], string> = {
  ai: "AI actions",
  replay_bytes: "Session replay",
  usage_events: "Usage events",
};

// What the AI total is made of.
const AI_PART_LABEL: Record<AiMetric, string> = {
  ai: "New requests, drafts and Ask",
  line_ai: "Chat assistant",
  fix_ai: "Code fixes",
  agent_ai: "Background reviewer",
  autopilot_ai: "Connected sources",
  signals_ai: "Topics and reviews",
};

// The plan feature each part comes from. A part the plan doesn't have shows only
// when something was counted (before a downgrade).
const AI_PART_FEATURE: Record<AiMetric, Feature> = {
  ai: "ai", line_ai: "ai_agents", fix_ai: "fix", agent_ai: "ai_agents", autopilot_ai: "integrations", signals_ai: "ai_agents",
};

// Each paid plan's card lists what it adds over the plan below it.
const UPGRADES: { id: PaidPlan; over: Plan }[] = [
  { id: "team", over: "free" },
  { id: "growth", over: "team" },
];

export const dynamic = "force-dynamic";
export const metadata = { title: "Billing · Settings" };

// A plan's customer-facing lines from PLAN_FEATURES. With `over`, only what the
// plan adds on top of that one: new features, or a bigger allowance.
function featureLines(plan: Plan, over?: Plan): (FeatureLine & { feature: Feature | null })[] {
  return PLAN_FEATURES
    .filter(f => f.plans.includes(plan))
    .filter(f => !over || !f.plans.includes(over) || f.limits?.[over] !== f.limits?.[plan])
    .map(f => ({ label: f.label, feature: f.feature, limit: f.limits?.[plan] }));
}

// Human-readable bytes for the replay-storage meter (1024-based, MB/GB).
function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

// Whole days from now until `d` (negative if past). Used for the trial
// countdown copy ("ends in 3 days").
function daysUntil(d: Date | null): number | null {
  if (!d) return null;
  return Math.ceil((d.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
}

function statusLabel(status: string | null): string {
  if (!status) return "Free";
  switch (status) {
    case "active":     return "Active";
    case "trialing":   return "Trialing";
    case "past_due":   return "Past due";
    case "canceled":   return "Canceled";
    case "incomplete": return "Incomplete";
    case "unpaid":     return "Unpaid";
    default:           return status;
  }
}

const NOTICE = {
  background: "var(--surface-2)",
  border: "var(--border)",
  borderRadius: "var(--r-sm)",
  padding: "10px 12px",
  lineHeight: 1.55,
} as const;

const ERR_NOTICE = {
  background: "var(--err-bg)",
  border: "1px solid var(--err-border)",
  color: "var(--err-text)",
  borderRadius: "var(--r-sm)",
  padding: "10px 12px",
  lineHeight: 1.55,
} as const;

export default async function BillingPage(
  props: {
    searchParams: Promise<{ stripe?: string; plan?: string; interval?: string; program?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const cloud = isCloud();
  const { workspace, user } = await getActiveSession();
  const isAdmin = may(user, "billing.manage");

  // ── self-host: AGPL-free messaging, no subscription mechanics ────
  if (!cloud) {
    return (
      <Card>
        <CardHead title="Billing" after={<Pill ring>Self-hosted</Pill>} />
        <div className="card-body col gap-3">
          <p className="text-sm note">
            You're <strong style={{ fontWeight: 500 }}>self-hosting Crumb</strong>, free under AGPL with no subscription fee and no usage limits.
          </p>
          <p className="text-xs muted note">
            <a href="https://crumb.localhostlabs.net" style={{ color: "var(--ink)" }}>Crumb Cloud</a> adds managed email, AI and one-click integrations.
          </p>
        </div>
      </Card>
    );
  }

  // ── Cloud: real subscription view ───────────────────────────────
  const status = workspace.subscriptionStatus;
  const active = isActiveStatus(status);
  const plan = workspacePlan(workspace);
  const enterprise = active && workspace.enterprise;
  const planName = enterprise ? "Enterprise" : planDisplayName(plan);
  const configured = stripeConfigured();
  const misconfigured = stripeKeyMisconfigured();
  // Members can't fix either one, so the env var detail is the operator's, in
  // the server log; the page says it in plain words.
  if (!configured) {
    log.warn("billing isn't configured: set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, and create prices with lookup keys team_monthly, team_annual, growth_monthly and growth_annual", { scope: "crumb/billing" });
  }
  if (misconfigured) {
    log.error("Stripe is in test mode on Cloud: checkouts complete but never charge. Set a live STRIPE_SECRET_KEY (sk_live_...)", { scope: "crumb/billing" });
  }
  const usage = await getUsageSummary(workspace);
  const parts = (line: UsageLine) => {
    const shown = (line.parts ?? []).filter(p => p.used > 0 || hasFeature(workspace, AI_PART_FEATURE[p.metric]));
    return shown.length > 1 ? shown : [];
  };
  // A trial has Team's features with a smaller AI allowance.
  const trial = inTrial(workspace) && !workspace.programGrant;
  const included = featureLines(plan).map(f => (
    f.limit && workspace.unlimitedUsage ? { ...f, limit: "Unlimited" }
      : f.feature === "ai" && trial ? { ...f, limit: `${TRIAL_AI_CAP} actions a month` } : f));

  // Back from Stripe Checkout. Until the webhook activates the plan, keep the
  // picker hidden so a slow activation can't invite a second payment.
  const checkout = searchParams.stripe === "success" || searchParams.stripe === "cancel" ? searchParams.stripe : null;
  const showPicker = !active && checkout !== "success";
  // The visitor's pick (from signup, or a canceled checkout), preselected.
  const pickedPlan: PaidPlan | null = searchParams.plan === "team" || searchParams.plan === "growth" ? searchParams.plan : null;
  const pickedInterval: BillingInterval = searchParams.interval === "month" ? "month" : "year";

  // A subscriber is offered the plans above theirs and moves up through
  // support, never by checking out a second subscription.
  const offered = showPicker ? UPGRADES : active && !enterprise ? UPGRADES.slice(UPGRADES.findIndex(u => u.id === plan) + 1) : [];
  let planCards: PlanCard[] = [];
  if (offered.length > 0) {
    const prices = await planPrices();
    planCards = offered.map(({ id, over }) => ({
      id,
      name: planDisplayName(id),
      intro: `Everything in ${planDisplayName(over)}, plus:`,
      features: featureLines(id, over),
      prices: prices[id],
    }));
  }

  return (
    <Card>
      <CardHead
        title="Billing"
        after={
          <Pill ring ringFill={active}>
            {statusLabel(status)}
          </Pill>
        }
      />
      <div className="card-body col gap-4">
        {checkout && <CheckoutReturn result={checkout} activated={active} planName={planName} />}

        {status === "past_due" && (
          <div className="text-sm" style={ERR_NOTICE}>
            <strong style={{ fontWeight: 600 }}>Your last payment failed.</strong> Update your
            card to keep your {planName} features. They stay on during a short grace
            period, then this workspace moves to the Free plan.
            {isAdmin ? " Open the billing portal below to fix it." : " Ask a workspace admin to update billing."}
          </div>
        )}

        {status === "trialing" && (() => {
          const left = daysUntil(workspace.currentPeriodEnd);
          return (
            <div className="text-sm" style={NOTICE}>
              <strong style={{ fontWeight: 600 }}>You're on a free trial.</strong>{" "}
              {left != null && left >= 0 && workspace.currentPeriodEnd
                ? `It ${left === 0 ? "ends today" : `ends in ${left} day${left === 1 ? "" : "s"}`} (${formatDate(workspace.currentPeriodEnd)}).`
                : "Add a payment method to keep your plan after the trial."}{" "}
              {isAdmin ? "Manage your card in the portal below." : ""}
            </div>
          );
        })()}

        {inTrial(workspace) && workspace.trialEndsAt && (() => {
          const left = daysUntil(workspace.trialEndsAt);
          return (
            <div className="text-sm" style={NOTICE}>
              <strong style={{ fontWeight: 600 }}>{trial ? "You're trying Team for free." : "You have Team for free."}</strong>{" "}
              More AI, integrations and CRM sync are on until {formatDate(workspace.trialEndsAt)}
              {left != null && left >= 0 ? ` (${left === 0 ? "today" : `${left} day${left === 1 ? "" : "s"} left`})` : ""}.
              {" "}No card was needed. Pick a plan below to keep them, or this workspace moves to Free.
            </div>
          );
        })()}

        {!configured && (
          <div className="text-sm" style={ERR_NOTICE}>
            Billing isn&apos;t available right now. Contact support.
          </div>
        )}

        {misconfigured && (
          <div className="text-sm" style={ERR_NOTICE}>
            <strong style={{ fontWeight: 600 }}>Payments are in test mode right now.</strong> A checkout
            completes but <strong style={{ fontWeight: 600 }}>never charges a card</strong>. Contact support before you upgrade.
          </div>
        )}

        <div className="col gap-1">
          <span className="eyebrow">Plan</span>
          <span className="serif text-md">{planName}</span>
        </div>

        <div className="col gap-2">
          <span className="eyebrow">Includes</span>
          <FeatureList items={[
            ...included,
            ...(enterprise ? ENTERPRISE_FEATURES.map(label => ({ label })) : []),
          ]} />
        </div>

        {workspace.currentPeriodEnd && (
          <div className="col gap-1">
            <span className="eyebrow">{status === "canceled" ? "Ended" : "Renews"}</span>
            <span className="text-md">{formatDate(workspace.currentPeriodEnd)}</span>
          </div>
        )}

        {usage.length > 0 && (
          <div className="col gap-2">
            <span className="eyebrow">This month</span>
            <div className="col gap-3">
              {usage.map(line => {
                const pct = line.cap ? Math.min(100, Math.round((line.used / line.cap) * 100)) : 0;
                const near = pct >= 80;
                const fmt = line.metric === "replay_bytes" ? formatBytes : (n: number) => n.toLocaleString("en-US");
                return (
                  <div key={line.metric} className="col gap-1">
                    <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
                      <span className="text-sm">{USAGE_LABEL[line.metric]}</span>
                      <span className="text-xs muted">{fmt(line.used)} / {line.cap === null ? "Unlimited" : fmt(line.cap)}</span>
                    </div>
                    {line.cap !== null && <div style={{ height: 4, borderRadius: 999, background: "var(--surface-2)", overflow: "hidden" }}>
                      <div style={{
                        width: `${pct}%`,
                        height: "100%",
                        borderRadius: 999,
                        background: near ? "var(--err-text)" : "var(--ember)",
                      }} />
                    </div>}
                    {parts(line).length > 0 && (
                      <ul className="col gap-1" aria-label="AI actions by kind" style={{ listStyle: "none", margin: "2px 0 0", padding: "0 0 0 12px" }}>
                        {parts(line).map(p => (
                          <li key={p.metric} className="row text-xs muted" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
                            <span>{AI_PART_LABEL[p.metric]}</span>
                            <span>{fmt(p.used)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {showPicker && (
          <>
            <p className="text-sm muted note">
              {isAdmin
                ? "Upgrade for more AI, code fixes and integrations. Cancel any time from the billing portal."
                : "Paid plans add more AI, code fixes and integrations. Ask a workspace admin to upgrade."}
            </p>
            <PlanPicker
              plans={planCards}
              initialPlan={pickedPlan}
              initialInterval={pickedInterval}
              canBuy={isAdmin && configured}
            />
          </>
        )}

        {active && planCards.length > 0 && (
          <>
            <PlanPicker
              plans={planCards}
              initialPlan={pickedPlan}
              initialInterval={pickedInterval}
              canBuy={isAdmin}
              upgradeFrom={planName}
            />
          </>
        )}

        {active && configured && isAdmin && workspace.stripeSubscriptionId && (
          <>
            <ManageButton />
          </>
        )}

        {searchParams.program === "ok" && (
          <div className="text-sm" role="status" style={NOTICE}>
            <strong style={{ fontWeight: 600 }}>You&apos;re in.</strong> Team is free for this workspace for 12 months.
          </div>
        )}
        {searchParams.program && isProgramCode(searchParams.program) && (
          <div className="text-sm" role="alert" style={ERR_NOTICE}>{PROGRAM_MESSAGES[searchParams.program]}</div>
        )}

        {isAdmin && !active && !workspace.programGrant && (
          <details className="col gap-3">
            <summary className="text-sm" style={{ cursor: "pointer", fontWeight: 600 }}>
              Startup or open-source project? Get Team free for 12 months
            </summary>
            <p className="text-sm muted note" style={{ marginTop: 8 }}>
              Open-source projects need a public GitHub repository with an OSI-approved license. Startups must be
              under 3 years old with under $5M raised, and your sign-in email must be on the startup&apos;s domain.
              Approval is instant.
            </p>
            <form action={applyForProgram} className="col gap-3">
              <fieldset className="col gap-2" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="text-sm" style={{ marginBottom: 6 }}>Apply as</legend>
                <label className="row gap-2 text-sm"><input type="radio" name="kind" value="oss" defaultChecked /> Open-source project</label>
                <label className="row gap-2 text-sm"><input type="radio" name="kind" value="startup" /> Startup</label>
              </fieldset>
              <label className="col gap-1 text-sm">GitHub repository (open source)
                <input className="input" name="repo" placeholder="https://github.com/owner/repo" autoComplete="url" />
              </label>
              <label className="col gap-1 text-sm">Startup website (startups)
                <input className="input" name="website" placeholder="example.com" autoComplete="url" />
              </label>
              <label className="row gap-2 text-sm">
                <input type="checkbox" name="attest" /> My startup is under 3 years old and has raised under $5M.
              </label>
              <div><button className="btn" type="submit">Apply</button></div>
            </form>
          </details>
        )}

        {!isAdmin && !showPicker && (
          <p className="text-xs muted" style={{ margin: 0 }}>
            Only workspace admins can manage billing.
          </p>
        )}
      </div>
    </Card>
  );
}
