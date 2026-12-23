import type { AccountRisk } from "./churn";

// Why an account is at risk, in words a teammate can check. The tests are the
// ones that set the level (lib/insights/churn.ts), most serious first. Pure,
// so the list, Home and the request page all say the same.

type Signals = Pick<AccountRisk, "riskLevel" | "avgSentiment" | "sentimentTrend" | "openSevereCount" | "wentQuiet" | "activityTrend">;

/** Up to two reasons, or none when the account is not at risk. */
export function riskReasons(r: Signals): string[] {
  if (r.riskLevel === "low") return [];
  const out: string[] = [];
  if (r.openSevereCount > 0) out.push(`${r.openSevereCount} serious ${r.openSevereCount === 1 ? "problem" : "problems"} open`);
  if (r.wentQuiet) out.push("stopped using the product");
  if (r.avgSentiment != null && r.avgSentiment <= -0.2) out.push("unhappy messages");
  else if (r.sentimentTrend != null && r.sentimentTrend < 0) out.push("messages less happy than last month");
  else if (r.avgSentiment != null && r.avgSentiment < 0) out.push("slightly unhappy messages");
  if (!r.wentQuiet && r.activityTrend != null && r.activityTrend < 0) out.push("using it less than last month");
  return out.slice(0, 2);
}

export const riskWord = (level: AccountRisk["riskLevel"]) => (level === "high" ? "high risk" : "at risk");
