import type { Lane } from "./decide";

// What a request's destination is called on screen. The names live here, not
// next to the rules in decide.ts: that file is frozen between AI test runs
// (scripts/ai-gate-check.mts), and a label is no reason to run them again.
// Client-safe.
export const LANE_NAME: Record<Lane, string> = { fix: "Auto-fix", product: "Product team", person: "A teammate" };

// Where a request ends up, the main place first: a fix, else the team, else the
// lane, else the teammate. "A teammate" is only said when nobody is named, and
// a team named like its lane is said once.
export function placeNames({ team, lane, person }: { team?: string | null; lane: Lane | null; person?: string | null }): string[] {
  const name = !lane || (lane === "person" && (team || person)) ? null : LANE_NAME[lane];
  const all = lane === "fix" ? [name, team, person] : [team, name, person];
  return [...new Set(all.filter((x): x is string => !!x))];
}

/** A lane inside a sentence: "Sent FB-1 to the product team". */
export const laneWords = (lane: Lane): string => (lane === "fix" ? "auto-fix" : lane === "product" ? "the product team" : "a teammate");
