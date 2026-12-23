// When the answer to a waiting customer is due, one rule for the inbox and
// "Waiting on you". The target is the team's (Automation > Reply times), else
// the workspace's. It counts from the customer's last message, so a second
// question is due like the first. Pure.

export type DueInput = {
  /** The customer's last unanswered message (waitingSince in lib/loop.ts). */
  sinceMs: number;
  targetHours: number | null;
  /** Set when a rule or a teammate put it in a team; holds until the first answer. */
  firstDueMs?: number | null;
  answeredBefore?: boolean;
};

export function answerDueMs(x: DueInput): number | null {
  if (!x.answeredBefore && x.firstDueMs != null) return x.firstDueMs;
  return x.targetHours && x.targetHours > 0 ? x.sinceMs + x.targetHours * 3_600_000 : null;
}

const span = (ms: number) =>
  ms >= 86_400_000 ? `${Math.round(ms / 86_400_000)}d` : ms >= 3_600_000 ? `${Math.round(ms / 3_600_000)}h` : `${Math.max(1, Math.round(ms / 60_000))}m`;

/** "Late by 2d" or "Due in 3h". */
export function dueText(dueMs: number, now: number): { text: string; late: boolean } {
  const left = dueMs - now;
  return left <= 0 ? { text: `Late by ${span(-left)}`, late: true } : { text: `Due in ${span(left)}`, late: false };
}
