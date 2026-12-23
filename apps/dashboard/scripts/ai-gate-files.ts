// What the AI tests' results depend on: change one of these and they have to run
// again (lib/flow/gate.ts).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const GATED = [
  "lib/flow/decide.ts", "lib/flow/topic.ts",
  "lib/fix/write.ts", "lib/fix/test.ts", "lib/fix/find.ts", "lib/fix/patch.ts", "lib/fix/rules.ts",
  "lib/ai/fix.ts", "lib/ai/guard.ts", "lib/ai/triage.ts", "lib/line/shield.ts",
  "scripts/flow-eval.mts", "scripts/flow-eval-cases.mts", "scripts/flow-topic-cases.ts",
  "scripts/fix-eval.mts", "scripts/fix-eval-cases-shop.mts",
];

export function gatePrint(root: string): string {
  const h = createHash("sha256");
  for (const f of GATED) h.update(`${f}\n${readFileSync(join(root, f), "utf8").replace(/\r\n/g, "\n")}\n`);
  return h.digest("hex");
}
