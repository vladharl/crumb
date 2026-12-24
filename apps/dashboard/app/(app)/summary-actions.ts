"use server";

import { may } from "@/lib/permissions";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { getSummary, startSummary, summaryDue, summaryRequests, summaryState, type SummaryKind, type SummaryState } from "@/lib/summaries";

const KINDS: SummaryKind[] = ["account", "initiative", "area"];
const no = (error: string): SummaryState => ({ running: false, error });

/**
 * Starts a summary and returns at once; checkSummary follows it. `auto` is the
 * page asking by itself: it runs only when the summary is out of date.
 */
export async function runSummary(kind: string, id: string, auto: boolean): Promise<SummaryState> {
  const { workspace, user } = await getActiveSession();
  const k = kind as SummaryKind;
  if (!KINDS.includes(k)) return no("Not found.");
  if (isDemo(workspace) || (!auto && !may(user, "requests.edit"))) return no("Viewers can read summaries but not make them.");
  if (auto) {
    const state = summaryState(workspace.id, k, id);
    if (state.running || state.error) return state;
    const row = await getSummary(workspace.id, k, id);
    if (!summaryDue(row, await summaryRequests(workspace, k, id))) return { running: false, error: null };
  }
  startSummary(workspace, user.id, k, id, auto);
  return summaryState(workspace.id, k, id);
}

export async function checkSummary(kind: string, id: string): Promise<SummaryState> {
  const { workspace } = await getActiveSession();
  return summaryState(workspace.id, kind as SummaryKind, id);
}
