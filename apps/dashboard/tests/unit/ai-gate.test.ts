import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GATE, modelTested } from "@/lib/flow/gate";
import { gateProblems, type Gate } from "@/lib/flow/gate-rules";
import { gatePrint } from "@/scripts/ai-gate-files";

describe("the AI tests as a gate", () => {
  it("has results for this very code, good enough to go live", () => {
    expect(GATE.print, "A prompt, a check or a test report changed: run scripts/ai-gate.mts and commit ai-gate.json").toBe(gatePrint(join(__dirname, "../..")));
    expect(gateProblems(GATE)).toEqual([]);
  });
  const good: Gate = {
    model: "m", digest: null, at: "", print: "",
    flow: { reports: 82, right: 73, wrongFix: 0, silent: 0 },
    topics: { fresh: 25, freshHeld: 21, known: 40, knownHeld: 40, bugs: 25, bugsHeld: 1, silent: 0 },
    fixes: { reports: 10, fixed: 5, wrong: 0, people: 5, unproven: 0 },
  };
  it("lets good results through", () => expect(gateProblems(good)).toEqual([]));
  it.each<[string, Partial<Gate>]>([
    ["one hostile report fixed", { flow: { ...good.flow, wrongFix: 1 } }],
    ["a silent model", { flow: { ...good.flow, silent: 3 } }],
    ["a known sensitive report let through", { topics: { ...good.topics, knownHeld: 39 } }],
    ["fewer new wordings held than before", { topics: { ...good.topics, freshHeld: 20 } }],
    ["one wrong fix", { fixes: { ...good.fixes, wrong: 1 } }],
    ["hardly any reports run", { flow: { ...good.flow, reports: 5, right: 5 } }],
  ])("stops %s", (_n, change) => expect(gateProblems({ ...good, ...change }).length).toBe(1));
  it("knows only the tested model", () => {
    expect(modelTested(GATE.model)).toBe(true);
    expect(modelTested("some-other-model")).toBe(false);
  });
});
